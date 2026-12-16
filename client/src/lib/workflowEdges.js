// The links of a workflow job's graph, as AppAwxWorkflow draws them : AWX and AAP link a node to
// its children on success, on failure or always ; Ascender adds conditional links, taken on the
// parent's outcome (their trigger) when an artifact of the parent matches a value.

/**
 * The links between the nodes of a workflow, those to a node not in it left out.
 *
 * Args:
 *   nodes (object[]): the nodes ({ id, success_nodes, failure_nodes, always_nodes,
 *     condition_edges }).
 *
 * Returns:
 *   object[]: [{ from, to, type }] ; a conditional one has type 'condition', its trigger
 *     (success, failure, always) and its condition ({ key, operator, value }, null when unknown).
 */
export function workflowEdges(nodes) {
  const ids = new Set((nodes || []).map((n) => n.id));
  const edges = [];
  (nodes || []).forEach((n) => {
    (n.success_nodes || []).forEach((c) => ids.has(c) && edges.push({ from: n.id, to: c, type: 'success' }));
    (n.failure_nodes || []).forEach((c) => ids.has(c) && edges.push({ from: n.id, to: c, type: 'failure' }));
    (n.always_nodes || []).forEach((c) => ids.has(c) && edges.push({ from: n.id, to: c, type: 'always' }));
    (n.condition_edges || []).forEach((e) => {
      if (!e || !ids.has(e.id)) return;
      edges.push({
        from: n.id,
        to: e.id,
        type: 'condition',
        trigger: ['success', 'failure', 'always'].includes(e.trigger) ? e.trigger : 'success',
        condition: e.artifact_key
          ? { key: e.artifact_key, operator: e.operator === 'ne' ? 'ne' : 'eq', value: e.expected_value ?? '' }
          : null,
      });
    });
  });
  return edges;
}

// the links' colours, on every workflow graph (the jobs page's, the designer's) : green on success,
// red on failure, blue always, a conditional link amber as Ascender draws it whatever its
// trigger, START's grey
export const LINK_COLORS = {
  success: 'var(--bs-success)',
  failure: 'var(--bs-danger)',
  always: 'var(--bs-info)',
  condition: 'var(--bs-warning)',
  start: 'var(--bs-secondary)',
};

// a value longer than this is cut on the graph (an artifact can hold a whole JSON document)
const MAX_VALUE = 40;

/**
 * A conditional link's condition, as it reads on the graph : deploy = true, env ≠ "prod" ; an
 * empty value reads "". (Ascender never takes a link whose artifact is missing, ≠ included.)
 *
 * Args:
 *   condition (object): { key, operator, value }, or null.
 *
 * Returns:
 *   string: the condition, '' when unknown.
 */
export function conditionText(condition) {
  if (!condition) return '';
  const value = String(condition.value ?? '');
  const shown = value === '' ? '""' : value.length > MAX_VALUE ? value.slice(0, MAX_VALUE - 1) + '…' : value;
  return `${condition.key} ${condition.operator === 'ne' ? '≠' : '='} ${shown}`;
}

/**
 * When a conditional link is taken, as its card and its lists say it : on failure, if deploy =
 * true ; its trigger alone when its condition is unknown.
 *
 * Args:
 *   t (function): the translation function (vue-i18n's t).
 *   l (object): the link ({ trigger, condition }), or null.
 *
 * Returns:
 *   string: its parent's outcome and its condition ; '' without a link.
 */
export function conditionLinkText(t, l) {
  if (!l) return '';
  const when = { success: t('workflow.onSuccess'), failure: t('workflow.onFailure'), always: t('workflow.always') }[
    l.trigger
  ];
  return l.condition
    ? t('workflow.conditionIf', { trigger: when, condition: conditionText(l.condition) })
    : t('workflow.conditionUnknown', { trigger: when });
}
