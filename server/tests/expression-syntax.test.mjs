// What a server expression may be made of (lib/expressionSyntax.js), checked on the parsed
// expression after the text rules of sanitizeExpression.
//
// Most refused cases here passed the text rules and reached the Function constructor, or
// changed the function library for everybody. None of them is executed : each case asserts
// the refusal.
import { test, describe, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { assertDocumentedSyntax } from "../src/lib/expressionSyntax.js";
import Expression from "../src/models/expression.model.js";

// the function library reaches for the database ; two of its functions are enough here
vi.mock("../src/functions/default.js", () => ({ default: { fnLs: () => [], fnCopy: (x) => x } }));
vi.mock("../src/functions/custom.js", () => ({ default: {} }));

describe("the ways to a class or a prototype that no word list sees", () => {
  for (const expr of [
    "fn.z1=fn.fnLs['con'+'structor'],fn.z2=fn.z1('return 1'),fn.z2()",
    "(fn.fnLs['con'+'structor']).call(0,'return 1').call()",
    "fn.fnLs['\\x63onstructor']",
    "fn.fnLs.\\u0063onstructor",
    "fn.fnLs[`constructor`]",
    "fn.fnLs[fn.fnTrim('constructor')]",
    "fn.fnLs[['constructor']]",
    "fn.fnLs[true?'constructor':0]",
    "fn.fnLs['con'+0]",
    "((Object).getOwnPropertyDescriptor((Object).getPrototypeOf(fn.fnLs),'constructor').value).call(0,'return 1').call()",
    "(({constructor:c})=>c)",
    "(({['con'+'structor']:c})=>c)",
    "(([{constructor:c}])=>c)",
    "((a=fn.fnLs.constructor)=>a)",
    "fn.a().__lookupGetter__('__proto__')",
    "fn.fnLs.bind",
    "{x:fn.fnLs['con'+'structor']}",
  ]) test(`refuses ${expr}`, () => { assert.throws(() => assertDocumentedSyntax(expr), /not allowed/); });
});

describe("nothing but fn, fnc and data", () => {
  for (const expr of [
    "fn.fnLs=1", "fn.fnLs++", "delete fn.fnLs", "({}).x=1", "[fn.fnLs]=[1]",
    "this", "arguments", "sanitized", "logger", "sanitizeExpression", "(Object)", "(Array).from([1])",
    "new Date", "(function(){return this})", "(()=>{return 1})", "(class{})", "import('fs')", "new.target",
    "({get a(){return 1}})", "({['a']:1})", "({__proto__:fn})", "(fn=>fn.x('a'))", "(x=>x)('a')", "fn.a()['b']()",
    "if(1)1", "var a=1", "{x:while(1)1}",
  ]) test(`refuses ${expr}`, () => { assert.throws(() => assertDocumentedSyntax(expr), /not allowed|SyntaxError|Unexpected|Cannot|token/); });

  // read as an expression this is a division by a harmless string ; eval reads a block, a
  // regular expression, and then code
  test("a text that starts with a brace is read the way eval reads it", () => {
    assert.throws(() => assertDocumentedSyntax(`{}/"/[fn.fnLs['con'+'structor']]+"/+'"'`), /not allowed|Unterminated|token/);
  });
});

describe("the documented expressions stay possible", () => {
  for (const expr of [
    "1 + 2 * 3", "'a' + \"b\"", "undefined", "-1", "!true", "(1 + 2) * 3",
    "fn.fnRestBasic('get','https://api.example.com/users','','my_api_cred','')",
    "fn.fnReadYamlFile('/app/x.yml', '.my_list')",
    "fnc.myCustomFunction('a',{b:1,'c-d':[1,2]})",
    "fn.fnTime().add(30,'day').format('YYYY-MM-DD')",
    "('Ab').toLowerCase()", "(fn.fnRead('x')).filter(x => x.name.includes('a'))",
    "[...[{name:'x'}],...fn.a()]", "[{name:'foo'}].slice(-1)[0].name", "fn.a()['name']", "fn.a()[0]['full-name']",
    "fn.a()[1+1]", "fn.a()[5-1].name", "fn.a()?.b ?? 'none'", "fn.a() ? 'yes' : 'no'",
    "(fn.a()).map(([k, v]) => ({ name: k, ...v }))", "(fn.a()).map(({ name, os: system }, i) => name + system + i)",
    "(fn.a()).replace(/[a-z]+/g, '-')", "fn.echo('please import the constructor')", "{vcenter:'x'}", "Math.PI * 2", "typeof fn.a()",
  ]) test(`accepts ${expr}`, () => { assert.equal(assertDocumentedSyntax(expr), expr); });
});

// The check is only worth something where the expression is run, in both modes that promise it.
describe("the model refuses them before eval, in strict and in paranoid", () => {
  const attacks = [
    "(fn.fnLs['con'+'structor']).call(0,'return 6*7').call()",
    // no method on a result, so the paranoid text rules let it through as well
    "[fn.a=fn.fnLs['con'+'structor'],fn.a=fn.a('return 6*7'),fn.a()][2]",
    "fn.z1=fn.fnLs['con'+'structor'],fn.z2=fn.z1('return 6*7'),fn.z2()",
  ];
  const before = process.env.EXPRESSION_SANITIZER;
  afterEach(() => { if (before === undefined) delete process.env.EXPRESSION_SANITIZER; else process.env.EXPRESSION_SANITIZER = before; });
  for (const mode of ["strict", "paranoid"]) {
    for (const expr of attacks) {
      test(`${mode} refuses ${expr}`, async () => {
        process.env.EXPRESSION_SANITIZER = mode;
        await assert.rejects(Expression.execute(expr, true), /Abuse attempt/);
      });
    }
    test(`${mode} runs a documented expression`, async () => {
      process.env.EXPRESSION_SANITIZER = mode;
      assert.equal(await Expression.execute("fn.fnCopy('a') + 1 * 2", true), "a2");
    });
  }
});
