// What a wizard step reads from the steps before it, through $(__parent__.<step>.<field>) : every step
// is its own form (AppForm), so a change in one has to be told to the fields of the others reading it.
import Helpers from '@/lib/Helpers';

/**
 * The values of earlier steps a field is worked out from : by its expression, its query or its default.
 *
 * Only the steps before its own count : two steps reading each other would work each other out for ever.
 *
 * Args:
 *   field (object): the field's definition.
 *   steps (Array<string>): the names of the steps before the field's own.
 *
 * Returns:
 *   Array<string>: their paths, as written between the brackets ("__parent__.basics.kind"), each once.
 */
export function earlierReads(field, steps) {
  const found = [field?.expression ?? field?.query, field?.default]
    .filter((text) => typeof text === 'string')
    .flatMap((text) => [...text.matchAll(/\$\(([^)]+)\)/g)].map((match) => match[1]))
    .filter((path) => {
      const [root, step, name] = path.split('.');
      return root === '__parent__' && !!name && steps.includes(step);
    });
  return [...new Set(found)];
}

/**
 * Where a path leads.
 *
 * Args:
 *   path (string): the path, from earlierReads ("__parent__.basics.hosts[0].name").
 *
 * Returns:
 *   object: { step, field }, the step's name and the field's ("basics" and "hosts").
 */
export function targetOf(path) {
  const [, step, field] = path.split('.');
  return { step, field: field.replace(/\[.*$/, '') };
}

/**
 * What some paths hold now, as one text to compare with what they held before.
 *
 * Args:
 *   paths (Array<string>): the paths, from earlierReads.
 *   parentData (object): every step's values, by step name.
 *
 * Returns:
 *   string: the same text for the same values. A path that leads nowhere counts as no value.
 */
export function earlierValues(paths, parentData) {
  return JSON.stringify(
    paths.map((path) => {
      try {
        // undefined and null are two values to an expression, and one to JSON
        const value = Helpers.replacePlaceholders(path, { __parent__: parentData || {} });
        return value === undefined ? [] : [value];
      } catch {
        return [];
      }
    }),
  );
}
