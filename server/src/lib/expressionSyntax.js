'use strict';

// What a server expression may be made of, checked on the PARSED expression.
//
// sanitizeExpression (models/expression.model.js) reads the expression as text and refuses
// words. Text has too many spellings for that to hold : `fn.x['con'+'structor']`,
// `fn.x['\x63onstructor']`, `fn.x.\u0063onstructor` and
// `(Object).getOwnPropertyDescriptor(...,'constructor').value` all name the same thing, and
// none of them shows the word where the text rules look. So here the expression is parsed,
// and only the constructs a server expression is documented to use are let through. What is
// not listed is refused, whatever it is called.
//
// It runs AFTER the text rules, in the strict and the paranoid mode, so it only ever refuses
// more : nothing the text rules refuse becomes possible.
import { parse } from 'acorn';

// The only names an expression can start from. No Object, no Function, no this : everything
// else an expression can touch is data, or what an fn. / fnc. function returned.
const GLOBALS = new Set(['fn', 'fnc', 'undefined', 'NaN', 'Infinity', 'Math']);

// Members that lead from a value to its class or its prototype, or that run a function
// under another name than its own.
const FORBIDDEN_MEMBERS = new Set([
  'constructor', 'prototype', '__proto__',
  '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
  'call', 'apply', 'bind', 'caller', 'callee',
]);

const NUMERIC_OPERATORS = new Set(['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>']);

function refuse(what) {
  throw new Error(`Abuse attempt of eval function, ${what} is not allowed in a server expression, try runLocal`);
}

function checkMemberName(name) {
  if (FORBIDDEN_MEMBERS.has(String(name))) refuse(`the property '${name}'`);
}

// An index that can only turn out to be a number, so never a property name.
function isNumeric(node) {
  switch (node.type) {
    case 'Literal': return typeof node.value === 'number';
    case 'UnaryExpression': return ['-', '+', '~'].includes(node.operator);
    case 'BinaryExpression':
      return NUMERIC_OPERATORS.has(node.operator) || (node.operator === '+' && isNumeric(node.left) && isNumeric(node.right));
    case 'ConditionalExpression': return isNumeric(node.consequent) && isNumeric(node.alternate);
    default: return false;
  }
}

// The names a parameter introduces : x, [a, b], { name, os: system }, ...rest
function declare(pattern, names) {
  switch (pattern?.type) {
    case undefined: return;
    case 'Identifier':
      if (GLOBALS.has(pattern.name)) refuse(`a parameter called '${pattern.name}'`);
      names.add(pattern.name);
      return;
    case 'ArrayPattern': pattern.elements.forEach((x) => declare(x, names)); return;
    case 'RestElement': declare(pattern.argument, names); return;
    case 'ObjectPattern':
      for (const p of pattern.properties) {
        if (p.type === 'RestElement') { declare(p.argument, names); continue; }
        if (p.computed) refuse('a computed key in a parameter');
        checkMemberName(p.key.name ?? p.key.value);
        declare(p.value, names);
      }
      return;
    default: refuse('a parameter with a default value');
  }
}

function check(node, names) {
  if (!node) return;
  const each = (list) => list.forEach((x) => check(x, names));
  switch (node.type) {
    case 'Literal': return;
    case 'Identifier':
      if (!names.has(node.name)) refuse(`the name '${node.name}'`);
      return;
    case 'ArrayExpression': return each(node.elements);
    case 'SpreadElement': return check(node.argument, names);
    case 'ObjectExpression':
      for (const p of node.properties) {
        if (p.type === 'SpreadElement') { check(p.argument, names); continue; }
        if (p.computed || p.method || p.kind !== 'init') refuse('a computed key or a method in an object');
        if ((p.key.name ?? p.key.value) === '__proto__') refuse("the property '__proto__'");
        check(p.value, names);
      }
      return;
    case 'UnaryExpression':
      if (node.operator === 'delete') refuse("'delete'");
      return check(node.argument, names);
    case 'BinaryExpression':
    case 'LogicalExpression': return each([node.left, node.right]);
    case 'ConditionalExpression': return each([node.test, node.consequent, node.alternate]);
    case 'SequenceExpression': return each(node.expressions);
    case 'ChainExpression': return check(node.expression, names);
    case 'MemberExpression':
      check(node.object, names);
      if (!node.computed) return checkMemberName(node.property.name);
      if (node.property.type === 'Literal' && typeof node.property.value === 'string') return checkMemberName(node.property.value);
      // a key put together while the expression runs cannot be read beforehand
      if (!isNumeric(node.property)) refuse('a property name that is not written out');
      return check(node.property, names);
    case 'CallExpression':
      // fn.name(...), or a method on a value : the thing called is always named
      if (node.callee.type !== 'MemberExpression' || node.callee.computed) refuse('a call that is not fn.name() or a method');
      check(node.callee, names);
      return each(node.arguments);
    case 'ArrowFunctionExpression': {
      if (!node.expression) refuse('a function body in { }');
      const inner = new Set(names);
      node.params.forEach((p) => declare(p, inner));
      return check(node.body, inner);
    }
    default: refuse(node.type);   // assignments, new, this, function, class, import(), ...
  }
}

/**
 * Refuses an expression that is made of anything but the documented building blocks.
 *
 * Args:
 *   expr (string): the expression, on one line, exactly as it will be evaluated.
 *
 * Returns:
 *   string: the same expression.
 *
 * Raises:
 *   Error: it uses something that is not on the list. A SyntaxError : it is not JavaScript.
 */
export function assertDocumentedSyntax(expr) {
  // Parsed as the PROGRAM eval() reads, not as an expression : a text that starts with a brace
  // means something else in each, and what is checked has to be what will run.
  const program = parse(expr, { ecmaVersion: 'latest', sourceType: 'script' });
  const statements = (list) => list.forEach((s) => {
    if (s.type === 'ExpressionStatement') check(s.expression, GLOBALS);
    // {name:'x'} : eval reads a block with a label, and gives the 'x'
    else if (s.type === 'BlockStatement') statements(s.body);
    else if (s.type === 'LabeledStatement') statements([s.body]);
    else refuse(s.type);
  });
  statements(program.body);
  return expr;
}
