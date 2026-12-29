<script setup>
/******************************************************************/
/*                                                                */
/*  AppLinkedText : a one-line text with its links                */
/*                                                                */
/*  What a form author writes on one line (a field's help, a      */
/*  form's description) shown as text, its http(s) urls and its   */
/*  [label](url) as links opening in a new tab (lib/linkify.js :  */
/*  the text escaped, then sanitized). A text without a link is   */
/*  plain interpolation, as before.                               */
/*                                                                */
/*  Props:                                                        */
/*      text: the text ; anything else is stringified              */
/*      inline: inside something that is a link already (a form's */
/*              tile) : spans standing for links, opened here     */
/*              without the click reaching the link around them   */
/*      links: false : its addresses stay text (a help whose      */
/*             addresses are examples)                            */
/*                                                                */
/******************************************************************/

import { computed } from 'vue';
import { linkify, hasLink, openInlineLink } from '@/lib/linkify';

const props = defineProps({
  text: { type: [String, Number], default: '' },
  inline: { type: Boolean, default: false },
  links: { type: Boolean, default: true },
});

const source = computed(() => String(props.text ?? ''));
// a text with a link : linkify's sanitized HTML ; without one, the text itself
const withLinks = computed(() => props.links && hasLink(source.value));
const html = computed(() => linkify(source.value, { inline: props.inline }));
</script>

<template>
  <!-- sanitized : the text escaped, then the links made (lib/linkify.js) -->
  <span
    v-if="withLinks"
    class="af-linked-text"
    v-html="html"
    @click="inline && openInlineLink($event)"
    @keydown="inline && openInlineLink($event)"
  ></span>
  <template v-else>{{ source }}</template>
</template>
