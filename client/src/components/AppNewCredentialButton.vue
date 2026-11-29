<script setup>
/******************************************************************/
/*                                                                */
/*  Add credential : the button of a record's Credentials tab,    */
/*  under its credential dropdown - the credentials' own dialog   */
/*  over the page, its type preset ; the credential it creates    */
/*  is said back (created), for the page to choose it. With       */
/*  section, the New dialog of another list (Add registry : the   */
/*  registries' dialog, config/settings.js registries).           */
/*                                                                */
/*  @props:                                                       */
/*      type: String - the credential type preset (ldap, smtp...) */
/*      disabled: Boolean - the record cannot be changed now      */
/*      section: String - the list whose dialog opens             */
/*            (credentials, registries)                           */
/*  @emits:                                                       */
/*      created: String - the new credential's name               */
/*                                                                */
/******************************************************************/
import { ref, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import getSettings from '@/config/settings';

const props = defineProps({
  type: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  // its words when the kind it makes says it better (New registry) ; New credential without
  label: { type: String, default: '' },
  // the list whose New dialog opens (getSettings' key) : the credentials, else another (registries)
  section: { type: String, default: 'credentials' },
});
const emit = defineEmits(['created']);
const { t } = useI18n();
// the list whose dialog opens : the credentials' unless section names another
const dialogSettings = computed(() => getSettings(t)[props.section]);
// what the dialog presets : the credential type, for a credential only
const presets = computed(() => (props.section === 'credentials' && props.type ? { credential_type: props.type } : {}));
const creator = ref(null);
</script>
<template>
  <BsButton icon="plus" :disabled="disabled" @click="creator?.newItem(presets)">{{
    label || t('settings.repositories.newCredential')
  }}</BsButton>
  <!-- the list's dialog only (the credentials', the registries'), over the page ; another list's
       keeps its own Add credential (a registry's login made on the way) -->
  <div class="af-nested-dialogs">
    <AppAdminMulti
      ref="creator"
      dialogOnly
      :canCreateChoices="section !== 'credentials'"
      :apiVersion="2"
      :settings="dialogSettings"
      @created="(name) => emit('created', name)"
    />
  </div>
</template>
