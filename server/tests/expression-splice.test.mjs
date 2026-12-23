// Several field values in ONE expression (placeholders.js splicePlaceholders).
//
// The values used to be spliced one after the other into the same text. A value holding the
// next field's placeholder, with a quote before it, moved that field's value to a place its
// quoting was not made for, and the value ran as code : any user of the form could call any
// fn. function with it. Where a value lands is now read from the form author's text alone.
import { test, describe } from "vitest";
import assert from "node:assert/strict";
import { spliceExpressionValues, replacePlaceholderInString } from "../src/lib/formEngine/placeholders.js";

const evaluate = (source) => {
  const calls = [];
  const fn = { get: (...a) => a, secret: () => { calls.push("secret"); return "SECRET"; } };
  return { value: new Function("fn", `return ${source}`)(fn), calls };
};
const both = (template, a, b) => {
  const ctx = { values: { a, b }, fieldOptions: { a: { type: "text" }, b: { type: "text" } } };
  const r = replacePlaceholderInString(template, ctx, false, "expression");
  return [["server", spliceExpressionValues(template, { a, b })], ["engine", r.value]];
};

describe("a value never moves or opens another one", () => {
  const attacks = [
    ["'$(b)", "')||0,fn.secret()//\""],
    ["$(b)", "'+fn.secret()+'"],
    ["\\$(b)", "'+fn.secret()//"],
    ["'__null__", "+fn.secret()+'"],
    ["'__undefined__", "+fn.secret()+'"],
    ["'__null__", "'+fn.secret()//"],
    ["__null__'", "'+fn.secret()//"],
  ];
  const templates = [
    "fn.get('http://h/$(a)','.r[] | select(.n==\"$(b)\")')",
    "fn.get('x$(a)','$(b)')",
    "fn.get('x$(a)' + $(b))",
    "fn.get('$(a).$(b)','$(a)')",
    "fn.get(\"x$(a)\",\"$(b)\")",
    "fn.get('$(a)','$(b)')",
  ];
  for (const template of templates) for (const [a, b] of attacks) {
    test(`${template} with ${a} and ${b}`, () => {
      for (const [who, source] of both(template, a, b)) {
        const { value, calls } = evaluate(source);
        assert.deepEqual(calls, [], who);
        // and both values are there, as the text they were
        const text = value.join("\n");
        assert.ok(text.includes(a) && text.includes(b), `${who} : ${text}`);
      }
    });
  }
});

describe("missing values and the author's own sentinels", () => {
  test("a missing value is the word undefined, with the single quotes around it", () => {
    assert.equal(spliceExpressionValues("fn.get('$(a)','x$(a)y',$(a))", {}), "fn.get(undefined,'xundefinedy',undefined)");
  });
  test("a sentinel the author wrote still stands for its word", () => {
    assert.equal(spliceExpressionValues("'$(a)' === '__null__' || '__undefined__'", { a: "x" }), "\"x\" === null || undefined");
  });
  test("a value that merely contains the word keeps it", () => {
    assert.equal(spliceExpressionValues("fn.get('$(a)')", { a: "a __null__ b" }), "fn.get(\"a __null__ b\")");
  });
  test("an escaped quote before a field is text, not the field's own quote", () => {
    assert.equal(evaluate(spliceExpressionValues("fn.get('\\'$(a)')", { a: "x" })).value[0], "'x");
  });
});
