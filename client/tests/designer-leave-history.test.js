// Leaving a designer section with unsaved changes, through the address : Back, Forward, a link.
//
// The files sections kept a guard of their own : it said no to the router at once, asked, then
// pushed the address again once the answer was to leave. A Back answered that way added an entry
// where the browser had gone back (the forward entries lost, the section twice in the history),
// and a Back cancelled had already been undone by the router before the question. Every section
// now uses useUnsavedGuard, whose router guard waits for the answer : the router itself then goes
// on or stays, and the history is the browser's own.
//
// Mounted for real here : a router on a memory history (its go() is the browser's Back and
// Forward), a page with the guard as the sections use it, the app's question answered through
// lib/unsavedPrompt.js as AppUnsavedDialog answers it.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createApp, defineComponent, h, ref } from 'vue';
import { createRouter, createMemoryHistory, RouterView } from 'vue-router';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { leavesDesignerSection } from '@/config/designerTabs';
import { unsavedPrompt, answerUnsaved, saveAndLeave } from '@/lib/unsavedPrompt';
import { readSource } from './designerSource';

/**
 * Lets the router's guards, the question and the navigation that follows run.
 *
 * Returns:
 *   Promise<void>: once the pending tasks ran.
 */
async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

// ─── the page : a section's file, its text changed or not, the guard as the sections use it ───
const saved = 'a: 1\n';
const content = ref(saved);
const loaded = ref(saved);
const dirty = {
  get value() {
    return content.value !== loaded.value;
  },
};
let saves = 0;

const Designer = defineComponent({
  setup() {
    useUnsavedGuard(
      dirty,
      async () => {
        saves++;
        loaded.value = content.value;
      },
      {
        canSave: () => true,
        discard: () => (content.value = loaded.value),
        asksOnUpdate: leavesDesignerSection,
      },
    );
    return () => h('div');
  },
});

let app;
let router;
let history;
// the entries the router added itself (push), not the browser's Back and Forward
let pushes;

beforeEach(async () => {
  content.value = loaded.value = saved;
  saves = 0;
  history = createMemoryHistory();
  router = createRouter({
    history,
    routes: [
      { path: '/designer/:view?/:item?/:editor?', component: Designer },
      { path: '/jobs', component: { render: () => h('div') } },
    ],
  });
  // three entries : a form, then a playbook's YAML, then its Visual tab
  await router.push('/designer/forms');
  app = createApp({ render: () => h(RouterView) });
  app.use(router);
  app.mount(document.createElement('div'));
  await router.isReady();
  await router.push('/designer/playbooks/yaml');
  await router.push('/designer/playbooks/visual');
  pushes = 0;
  const push = history.push.bind(history);
  history.push = (...args) => {
    pushes++;
    return push(...args);
  };
});

afterEach(() => {
  answerUnsaved(false);
  app.unmount();
});

describe('Back and Forward with unsaved changes in a designer section', () => {
  it('another tab of the same section asks nothing', async () => {
    content.value = 'a: 2\n';
    router.back();
    await settle();
    expect(unsavedPrompt.open).toBe(false);
    expect(router.currentRoute.value.path).toBe('/designer/playbooks/yaml');
    expect(content.value).toBe('a: 2\n');
  });

  it('Cancel keeps the address, the history and the changes', async () => {
    content.value = 'a: 2\n';
    router.go(-2);
    await settle();
    expect(unsavedPrompt.open).toBe(true);
    answerUnsaved(false);
    await settle();
    // the section and the address as they were, the file still changed
    expect(router.currentRoute.value.path).toBe('/designer/playbooks/visual');
    expect(history.location).toBe('/designer/playbooks/visual');
    expect(content.value).toBe('a: 2\n');
    // the same entries : Back to the YAML tab is still one step back, and asks nothing
    router.back();
    await settle();
    expect(unsavedPrompt.open).toBe(false);
    expect(router.currentRoute.value.path).toBe('/designer/playbooks/yaml');
    expect(pushes).toBe(0);
  });

  it('Leave without saving goes where Back went, the changes dropped, no entry added', async () => {
    content.value = 'a: 2\n';
    router.go(-2);
    await settle();
    answerUnsaved(true);
    await settle();
    expect(router.currentRoute.value.path).toBe('/designer/forms');
    expect(history.location).toBe('/designer/forms');
    expect(content.value).toBe(saved);
    // the forward entries kept, in their order : Forward lands on the playbook's tabs again
    router.forward();
    await settle();
    expect(router.currentRoute.value.path).toBe('/designer/playbooks/yaml');
    router.forward();
    await settle();
    expect(router.currentRoute.value.path).toBe('/designer/playbooks/visual');
    expect(pushes).toBe(0);
  });

  it('Save and leave saves, then goes', async () => {
    content.value = 'a: 3\n';
    router.go(-2);
    await settle();
    await saveAndLeave();
    await settle();
    expect(saves).toBe(1);
    expect(loaded.value).toBe('a: 3\n');
    expect(router.currentRoute.value.path).toBe('/designer/forms');
    expect(pushes).toBe(0);
  });

  it('a link out of the designer asks too, Cancel stays', async () => {
    content.value = 'a: 2\n';
    const going = router.push('/jobs');
    await settle();
    expect(unsavedPrompt.open).toBe(true);
    answerUnsaved(false);
    await going;
    expect(router.currentRoute.value.path).toBe('/designer/playbooks/visual');
    expect(content.value).toBe('a: 2\n');
  });

  it('without changes nothing asks', async () => {
    router.go(-2);
    await settle();
    expect(unsavedPrompt.open).toBe(false);
    expect(router.currentRoute.value.path).toBe('/designer/forms');
  });
});

describe('which addresses leave a section', () => {
  it('only another section or a page out of the designer', () => {
    const at = (path) => ({ path });
    expect(leavesDesignerSection(at('/designer/playbooks/visual'), at('/designer/playbooks/yaml'))).toBe(false);
    expect(leavesDesignerSection(at('/designer/playbooks'), at('/designer/playbooks/yaml'))).toBe(false);
    expect(leavesDesignerSection(at('/designer/forms'), at('/designer/playbooks/yaml'))).toBe(true);
    expect(leavesDesignerSection(at('/jobs'), at('/designer/playbooks/yaml'))).toBe(true);
  });
});

describe('the files and the execution environments use the shared guard', () => {
  it('no guard of their own that cancels and pushes the address again', () => {
    for (const file of ['components/AppProjectFiles.vue', 'components/AppRteImages.vue']) {
      const text = readSource(file);
      expect(text, file).toMatch(
        /useUnsavedGuard\(dirty, \(\) => save\(\), \{[^}]*asksOnUpdate: leavesDesignerSection/,
      );
      expect(text, file).not.toMatch(/onBeforeRouteUpdate|onBeforeRouteLeave|router\.push\(to\.fullPath\)/);
    }
  });
});
