/******************************************************************/
/*                                                                */
/*  A text typed in a dropdown and not added with its button      */
/*  (BsPickList) : not lost without a word. It is added when the  */
/*  focus leaves the whole field, or its menu closes ; Escape     */
/*  drops it.                                                     */
/*                                                                */
/******************************************************************/
import { onBeforeUnmount, onMounted } from 'vue';

/**
 * Adds or drops a pending text for as long as the component is mounted.
 *
 * Args:
 *   root (Ref<HTMLElement>): the whole field, its menu included.
 *   typed (Ref<string>): the text typed.
 *   add (Function): adds it, and empties it (nothing typed : does nothing).
 */
export function usePendingText(root, typed, add) {
  // before the click that takes the focus away (a link, Save) is handled ; another window taking
  // it is no leaving : it comes back
  const left = (event) => {
    if (document.hasFocus() && !root.value.contains(event.relatedTarget)) add();
  };
  const closed = () => add();
  // on the window : before Bootstrap closes the menu and stops the key at the document
  const escaped = (event) => {
    if (event.key === 'Escape') typed.value = '';
  };
  let field = null;
  onMounted(() => {
    field = root.value;
    field.addEventListener('focusout', left);
    field.addEventListener('hide.bs.dropdown', closed);
    window.addEventListener('keydown', escaped, true);
  });
  onBeforeUnmount(() => {
    field.removeEventListener('focusout', left);
    field.removeEventListener('hide.bs.dropdown', closed);
    window.removeEventListener('keydown', escaped, true);
  });
}
