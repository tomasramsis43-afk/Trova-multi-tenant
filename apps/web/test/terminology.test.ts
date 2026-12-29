import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WEB = resolve(process.cwd());
const API = resolve(WEB, '../api/src');

/** Words docs/TERMINOLOGY.md replaces: colloquial ones, and old names of screens and documents. */
const BANNED = new Set(
  (
    'مفيش لسه ولسه اللي واللي باللي ده دي كده مش ومش دلوقتي النهارده بكره علشان عشان تاني تانية ' +
    'فين إزاي ليه بتاع بتاعك محتاج محتاجة محتاجين ميعاد ميعادها ينفعش زرار القايمة لو زي ' +
    'الفلوس فلوس مكسب مكسبك المكسب الزبون زبون الموبايل موبايل الخزنة الشبكة العربون عربون الروشتة روشتة ' +
    'المنيو الوصفات المعمل بائع البائعين الخامات خامات فاضي فاضية ويتر'
  ).split(' '),
);
const COLLOQUIAL_VERB =
  /^(ات(سجل|غير|قفل|لغ|حفظ|عمل|رد|فوتر|دفع|حصل|سكن)|ما?بي?ت|بيت|بتت|هيت|هتت|هيد|بيد|بيع[تمر]).*|^ما.+ش$/;

/** What the parser and the search must keep understanding, whatever way it is typed. */
const SKIP_FILES = /lib\/commands\.ts$|imports\/import\.service\.ts$|\/i18n\/en\//;
const SKIP_LISTS = new Set(['aliases', 'keywords']);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.next' ? [] : files(path);
    return /\.tsx?$/.test(e.name) && !SKIP_FILES.test(path) ? [path] : [];
  });
}

function problems(path: string) {
  const code = readFileSync(path, 'utf8');
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, kind);
  const lines = code.split('\n');
  const found: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && SKIP_LISTS.has(node.name.getText(file))) return;
    if (
      ts.isLiteralExpression(node) ||
      ts.isJsxText(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isTemplateHead(node)
    ) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      if (lines[line]!.includes('terminology-ignore')) return;
      for (const word of node.text.match(/[\u0621-\u0652]+/g) ?? []) {
        if (BANNED.has(word) || COLLOQUIAL_VERB.test(word))
          found.push(`${path}:${line + 1} «${word}»`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found;
}

describe('screen text follows docs/TERMINOLOGY.md', () => {
  it('has no colloquial or retired words', () => {
    const paths = [
      ...['app', 'components', 'lib'].flatMap((d) => files(join(WEB, d))),
      ...files(API),
    ];
    expect(paths.length).toBeGreaterThan(300);
    expect(paths.flatMap(problems)).toEqual([]);
    // Parsing every source file takes longer than the default on a busy CI machine.
  }, 60_000);
});
