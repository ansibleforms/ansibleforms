<script setup>
/******************************************************************/
/*                                                                */
/*  The designer's New file of the forms, the categories and the  */
/*  constants (AppNameDialog) : a YAML file's name, a folder in   */
/*  it when it starts one ; the name checked on Create, a wrong   */
/*  one said in a toast.                                          */
/*                                                                */
/*  @props:                                                       */
/*      modelValue: String - the name typed (v-model)             */
/*                                                                */
/*  @emit:                                                        */
/*      create: the name, trimmed, once it is a YAML file's       */
/*      close: the dialog closed                                  */
/*                                                                */
/******************************************************************/
import { useI18n } from 'vue-i18n';
import { toast } from 'vue-sonner';

const { t } = useI18n();
const name = defineModel({ type: String, default: '' });
const emit = defineEmits(['create', 'close']);

// a YAML file, in a folder or not : letters, digits, dots, dashes and underscores
const YAML_FILE = /^[A-Za-z0-9._/-]+\.(yaml|yml)$/;

/**
 * Creates the file named, once its name is a YAML file's ; else says so.
 */
function create() {
  const value = (name.value || '').trim();
  if (!YAML_FILE.test(value)) {
    toast.error(t('designer.newFileInvalid'));
    return;
  }
  emit('create', value);
}
</script>
<template>
  <AppNameDialog
    v-model="name"
    :title="t('designer.newFileTitle')"
    icon="file-circle-plus"
    inputIcon="file"
    :label="t('designer.newFileLabel')"
    placeholder="my-forms.yaml"
    :help="t('designer.newFileHelp')"
    buttonIcon="plus"
    :buttonText="t('common.create')"
    @create="create()"
    @close="emit('close')"
  />
</template>
