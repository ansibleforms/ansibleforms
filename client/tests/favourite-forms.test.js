// Favourite forms on the forms page (pages/index.vue, lib/favouriteForms.js) : a star on each tile
// and list row, a click stars or unstars without opening the form ; a Favourites toggle next to
// the List / Tiles switch shows only the starred forms, remembered per user in this browser ; with
// none starred it says how to star one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const calls = [];
vi.mock('axios', () => ({
  default: {
    get: async (url) => {
      calls.push(['get', url]);
      return { data: { count: 2, records: ['Reset AD password', 'Unlock account'] } };
    },
    put: async (url) => {
      calls.push(['put', url]);
      return { data: {} };
    },
    delete: async (url) => {
      calls.push(['delete', url]);
      return { data: {} };
    },
  },
}));

const { loadFavourites, setFavourite, toggleKey, favouritesOnFor, rememberFavouritesOn, favouriteFilter } =
  await import('../src/lib/favouriteForms.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const page = readFileSync(path.join(here, '../src/pages/index.vue'), 'utf8');
const LANGS = ['en', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'pt', 'ja', 'zh', 'pl'];

const anna = { username: 'anna', type: 'local' };
const forms = [{ name: 'New VM' }, { name: 'Reset AD password' }, { name: 'Unlock account' }];

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe('the stars', () => {
  it("are the user's own, read from and written to the server", async () => {
    expect(await loadFavourites()).toEqual(['Reset AD password', 'Unlock account']);
    expect(calls[0][1]).toMatch(/^\/api\/v2\/favourite\?/);
    await setFavourite('Reset AD password', true);
    await setFavourite('Reset AD password', false);
    expect(calls.slice(1)).toEqual([
      ['put', '/api/v2/favourite/Reset%20AD%20password'],
      ['delete', '/api/v2/favourite/Reset%20AD%20password'],
    ]);
  });

  it('name a form with a slash in its name as one path segment', async () => {
    await setFavourite('Network/VLAN', true);
    expect(calls[0]).toEqual(['put', '/api/v2/favourite/Network%2FVLAN']);
  });

  it('sit on each tile and first in each list row, a click never opening the form', () => {
    // on a tile : beside its link (a button inside a link would follow it), its click stopped
    expect(page).toMatch(
      /class="btn af-star af-star-tile"[\s\S]*?@click\.stop\.prevent="toggleStar\(form\)"[\s\S]*?<router-link/,
    );
    // in the list : the first column, before the icon ; the row opens the form, the star does not
    const head = page.slice(page.indexOf('<thead>'), page.indexOf('</thead>'));
    expect(head.indexOf('af-star-cell')).toBeGreaterThan(-1);
    expect(head.indexOf('af-star-cell')).toBeLessThan(head.indexOf('af-icon-cell'));
    expect(page).toMatch(/<td class="af-star-cell[\s\S]*?@click\.stop="toggleStar\(form\)"/);
  });

  it('say what a click does : filled when starred, outlined while hovered ; the other way when not', () => {
    expect(page).toMatch(/:title="isFavourite\(form\) \? t\('forms\.removeFavourite'\) : t\('forms\.addFavourite'\)"/);
    expect(page).toMatch(/<template v-if="isFavourite\(form\)">\s*<FaIcon icon="star"[^>]*class="af-star-idle"/);
    expect(page).toMatch(
      /<FaIcon icon="star"[^>]*class="af-star-idle" \/>\s*<FaIcon icon="far,star"[^>]*class="af-star-hover"/,
    );
    expect(page).toMatch(/<FaIcon icon="far,star"[^>]*class="af-star-idle"/);
    expect(page).toMatch(/<FaIcon icon="star"[^>]*class="af-star-hover"/);
  });
});

describe('the Favourites toggle', () => {
  it('sits in the header actions, just before the Tiles / List view menu', () => {
    // the page's own toolbar : the last header actions (the first are its placeholders while it loads)
    const actions = page.slice(
      page.lastIndexOf('<template #headerActions>'),
      page.indexOf('</template>', page.lastIndexOf('<template #headerActions>')),
    );
    const toggle = actions.indexOf("t('forms.favourites')");
    const views = actions.indexOf(':actions="viewActions"');
    expect(toggle).toBeGreaterThan(-1);
    expect(views).toBeGreaterThan(-1);
    expect(toggle).toBeLessThan(views);
    expect(actions).toMatch(/@click="toggleFavourites"/);
  });

  it('is remembered per user in this browser', () => {
    expect(favouritesOnFor(anna)).toBe(false);
    rememberFavouritesOn(anna, true);
    expect(favouritesOnFor(anna)).toBe(true);
    // the same name signed in another way, or another user : their own
    expect(favouritesOnFor({ username: 'anna', type: 'ldap' })).toBe(false);
    expect(favouritesOnFor({ username: 'bob', type: 'local' })).toBe(false);
    rememberFavouritesOn(anna, false);
    expect(favouritesOnFor(anna)).toBe(false);
    // no user : nothing kept
    expect(toggleKey(null)).toBe('');
    rememberFavouritesOn(null, true);
    expect(localStorage.length).toBe(0);
  });

  it('shows only the starred forms when on, every form when off', () => {
    const starred = new Set(['Unlock account', 'Reset AD password']);
    expect(favouriteFilter(forms, starred, false)).toEqual(forms);
    // in the forms' own order
    expect(favouriteFilter(forms, starred, true).map((f) => f.name)).toEqual(['Reset AD password', 'Unlock account']);
    // a starred name no form has any more (renamed, deleted) : nothing shown for it
    expect(favouriteFilter(forms, ['Old name'], true)).toEqual([]);
    expect(page).toMatch(/favouriteFilter\(forms\.value, favourites\.value, favouritesOn\.value\)/);
  });

  it('says how to star a form when none is starred', () => {
    expect(page).toMatch(/v-if="favouritesOn && noFavourites"[\s\S]*?t\('forms\.noFavourites'\)/);
  });
});

describe('the texts', () => {
  it('are in every language', async () => {
    for (const lang of LANGS) {
      const { default: m } = await import(`../src/locales/${lang}.js`);
      for (const key of ['favourites', 'addFavourite', 'removeFavourite', 'noFavourites', 'favouriteFailed']) {
        expect(m.forms[key], `${lang} forms.${key}`).toBeTruthy();
      }
    }
  });

  it('say in English what was decided', async () => {
    const { default: en } = await import('../src/locales/en.js');
    expect(en.forms.favourites).toBe('Favourites');
    expect(en.forms.addFavourite).toBe('Add to favourites');
    expect(en.forms.removeFavourite).toBe('Remove from favourites');
    expect(en.forms.noFavourites).toBe('No favourite forms yet: star a form to find it here.');
  });
});

describe('the view menu', () => {
  const page = readFileSync(path.join(here, '..', 'src/pages/index.vue'), 'utf8');
  it('shows the view shown, a separate caret opening both, the one shown ticked', () => {
    expect(page).toMatch(/<BsDropdownButton\s+colorClass="outline-primary"[\s\S]*?:actions="viewActions"/);
    expect(page).toMatch(/:label="shownView === 'tiles' \? t\('forms\.tiles'\) : t\('forms\.list'\)"/);
    expect(page).toMatch(
      /\{ key: 'tiles', icon: 'th', label: t\('forms\.tiles'\), active: shownView\.value === 'tiles' \}/,
    );
    expect(page).toMatch(
      /\{ key: 'list', icon: 'th-list', label: t\('forms\.list'\), active: shownView\.value === 'list' \}/,
    );
    // the view picked shown at once, the forms drawn in it after
    expect(page).toMatch(/@action="pickView"/);
    expect(page).toMatch(/requestAnimationFrame\(\(\) =>\s*requestAnimationFrame/);
  });
});
