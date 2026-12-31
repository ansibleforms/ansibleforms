/******************************************************************/
/*                                                                */
/*  The types the New credential dialog offers : the app's own,   */
/*  and each credential type of the Designer by its name, as one  */
/*  of them. A custom credential's type is "custom" whichever it  */
/*  is made from : the option carries that one (custom_type).     */
/*                                                                */
/******************************************************************/

// the longest hint that fits its line, beside the label
const HINT_LENGTH = 60;

/**
 * The types to choose from, in the order of their names.
 *
 * Args:
 *   own (Array): the app's own options ([{ value, label, hint }]), 'custom' among them.
 *   types (Array): the Designer's credential types, as the server lists them.
 *   hint (string): what to say of one without a description.
 *
 * Returns:
 *   Array: the options ; one of a credential type has the fields it sets (set) and an id of its
 *     own. Without any type, 'custom' stays : its next step says where to make one.
 */
export function credentialTypeOptions(own, types, hint) {
  // one whose definition is not valid cannot be used (the Designer says why)
  const usable = (types || []).filter((c) => c?.name && !c.error);
  if (!usable.length) return own;
  const short = (text) => (text.length > HINT_LENGTH ? `${text.slice(0, HINT_LENGTH - 1).trimEnd()}…` : text);
  return [
    ...own.filter((o) => o.value !== 'custom'),
    ...usable.map((c, i) => ({
      id: `custom-${i}`,
      value: 'custom',
      label: c.name,
      hint: short(String(c.type?.description || hint).split('\n')[0]),
      set: { custom_type: c.name },
    })),
  ].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Whether an option is the one chosen : its value, and every field it sets.
 *
 * Args:
 *   option (object): the option.
 *   value (any): the radio's value.
 *   item (object): the record.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function isChosen(option, value, item) {
  return value === option.value && Object.entries(option.set || {}).every(([key, v]) => item?.[key] === v);
}
