<script setup>
/******************************************************************/
/*                                                                */
/*  Push to a repository : the one dialog every Designer section  */
/*  opens to say where its Push goes - local content (not in any  */
/*  repository yet) into a repository of the section's usage, or  */
/*  the forms' repository when there are several. A dropdown of   */
/*  the repositories, a New repository button on its own line     */
/*  under it (for a user who may make one), and Push.             */
/*                                                                */
/*  @props:                                                       */
/*      title: String - the dialog's title                        */
/*      help: String - the dropdown's help line (what moves)      */
/*      repositories: Array - the names to choose from            */
/*      selected: String - the name chosen at first (and once a   */
/*         new repository is made, that one)                      */
/*      canCreate: Boolean - New repository is offered            */
/*      busy: Boolean - a clone or a push is under way            */
/*      pushAll: Boolean - a Push all button as well (the forms   */
/*         with several repositories)                             */
/*                                                                */
/*  @emits:                                                       */
/*      push: String - the repository chosen                      */
/*      pushAll: every repository pushed                          */
/*      newRepository: the repositories' New dialog asked for     */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { ref, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps({
  title: { type: String, default: '' },
  help: { type: String, default: '' },
  repositories: { type: Array, default: () => [] },
  selected: { type: String, default: '' },
  canCreate: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  pushAll: { type: Boolean, default: false },
});
const emit = defineEmits(['push', 'pushAll', 'newRepository', 'close']);
const { t } = useI18n();

// ─── the choice ───────────────────────────────────────────────────────────────
// the repository chosen : the one given, else the first ; a new one given later takes its place
const picked = ref(props.selected || props.repositories[0] || '');
watch(
  () => [props.selected, props.repositories],
  () => {
    if (props.selected && props.repositories.includes(props.selected)) picked.value = props.selected;
    else if (!props.repositories.includes(picked.value)) picked.value = props.repositories[0] || '';
  },
  { deep: true },
);
// the dropdown's options
const options = computed(() => props.repositories.map((name) => ({ value: name, label: name })));
// none to choose from, and the user may not make one : who can
const helpText = computed(() =>
  props.repositories.length || props.canCreate ? props.help : t('designer.pushTarget.noneAsk'),
);
</script>
<template>
  <BsModal size="lg" icon="code-branch" @close="emit('close')">
    <template #title>{{ title || t('designer.pushTarget.title') }}</template>
    <template #default>
      <BsInput
        :isFloating="false"
        type="select"
        icon="code-branch"
        v-model="picked"
        :values="options"
        name="pushTarget"
        :label="t('designer.pushRepoLabel')"
        :disabled="busy"
        :emptyText="t('designer.pushTarget.none')"
        :help="helpText"
      />
      <!-- a repository of the section's usage made here : its own line, under the dropdown -->
      <div v-if="canCreate" class="mt-2">
        <BsButton icon="plus" :disabled="busy" @click="emit('newRepository')">{{
          t('designer.pushTarget.newRepository')
        }}</BsButton>
      </div>
    </template>
    <template #footer>
      <BsButton icon="code-branch" :disabled="busy || !picked" @click="emit('push', picked)">{{
        t('designer.pushTarget.push')
      }}</BsButton>
      <BsButton v-if="pushAll" icon="code-branch" :disabled="busy" @click="emit('pushAll')">{{
        t('designer.pushAll')
      }}</BsButton>
    </template>
  </BsModal>
</template>
