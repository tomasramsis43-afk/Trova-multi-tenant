import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { DONE } from '../lib/i18n/done';
import en from '../lib/i18n/en';
import { IMPORT_TYPES } from '../lib/import/fields';

const ROOT = resolve(process.cwd());
const ARABIC = /[\u0600-\u06FF]/;

/**
 * What is wrong with a translated file, and the dictionary keys it needs.
 * Allowed Arabic: the first argument of tr/trx, and module-level constants (translated
 * where they are rendered). A line marked i18n-ignore is left alone.
 */
function check(name: string, code: string) {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = code.split('\n');
  const problems: string[] = [];
  const keys: string[] = [];

  const lineOf = (n: ts.Node) => file.getLineAndCharacterOfPosition(n.getStart()).line;
  const report = (n: ts.Node, what: string) => {
    if (!lines[lineOf(n)]!.includes('i18n-ignore'))
      problems.push(`${name}:${lineOf(n) + 1} ${what}`);
  };
  const isTr = (n: ts.Node): n is ts.CallExpression =>
    ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    (n.expression.text === 'tr' || n.expression.text === 'trx');

  function visit(node: ts.Node, inFunction: boolean) {
    if (isTr(node)) {
      if (!inFunction) report(node, 'tr is called at module level');
      const [source, , context] = node.arguments;
      const prefix = context && ts.isStringLiteralLike(context) ? `${context.text}::` : '';
      // Every sentence the first argument can turn into is a key.
      const collect = (a: ts.Expression): void => {
        if (ts.isStringLiteralLike(a)) keys.push(prefix + a.text);
        else if (ts.isParenthesizedExpression(a)) collect(a.expression);
        else if (ts.isConditionalExpression(a)) {
          visit(a.condition, inFunction);
          collect(a.whenTrue);
          collect(a.whenFalse);
        } else if (ts.isBinaryExpression(a) && a.operatorToken.kind !== ts.SyntaxKind.PlusToken) {
          visit(a.left, inFunction);
          collect(a.right);
        } else if (ts.isTemplateExpression(a) || ts.isBinaryExpression(a)) {
          report(a, 'tr needs a fixed sentence; pass values as variables');
        } else visit(a, inFunction);
      };
      if (source) collect(source);
      node.arguments.slice(1).forEach((a) => visit(a, inFunction));
      return;
    }
    if (ts.isJsxText(node) && ARABIC.test(node.text)) report(node, 'Arabic text outside tr');
    if (ts.isStringLiteralLike(node) && ARABIC.test(node.text)) {
      if (inFunction) report(node, `Arabic string outside tr: ${node.text}`);
      else keys.push(node.text);
    }
    if (ts.isTemplateExpression(node)) {
      const text = [node.head, ...node.templateSpans.map((s) => s.literal)];
      if (text.some((t) => ARABIC.test(t.text))) report(node, 'Arabic template outside tr');
    }
    // A callback run while the file loads is still module level.
    const calledNow = ts.isFunctionLike(node) && ts.isCallExpression(node.parent) && !inFunction;
    const inside = inFunction || (ts.isFunctionLike(node) && !calledNow);
    ts.forEachChild(node, (child) => visit(child, inside));
  }
  visit(file, false);
  return { problems, keys };
}

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('translation coverage', () => {
  it('lists only files that exist', () => {
    expect(DONE.filter((f) => !existsSync(join(ROOT, f)))).toEqual([]);
  });

  it.each(DONE)('%s is fully translated', (path) => {
    const { problems, keys } = check(path, read(path));
    expect(problems).toEqual([]);
    expect(keys.filter((k) => !(k in en))).toEqual([]);
  });

  it('never calls tr at module level, in any file', () => {
    const problems = ['app', 'components', 'lib']
      .flatMap(sources)
      .flatMap((path) => check(path, read(path)).problems)
      .filter((p) => p.endsWith('module level'));
    expect(problems).toEqual([]);
  });

  it('has English with the same placeholders as the Arabic', () => {
    const marks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    const bad = Object.entries(en).filter(
      ([ar, text]) => ARABIC.test(text) || marks(ar) !== marks(text),
    );
    expect(bad).toEqual([]);
  });

  it('catches what it is meant to catch', () => {
    const { problems, keys } = check(
      'x.tsx',
      `const TITLES = { a: 'ثابت' };
       const early = tr('مبكر');
       function X() {
         return <p title="عنوان">نص {tr('مترجم', undefined, 'menu')} {\`عدد \${1}\`}</p>;
       }
       function Y(o: boolean) { return tr(o ? 'مفتوح' : 'مغلق') + tr('أ' + 'ب'); }`,
    );
    expect(problems.map((p) => p.split(' ').slice(1).join(' '))).toEqual([
      'tr is called at module level',
      'Arabic string outside tr: عنوان',
      'Arabic text outside tr',
      'Arabic template outside tr',
      'tr needs a fixed sentence; pass values as variables',
    ]);
    expect(keys).toEqual(['ثابت', 'مبكر', 'menu::مترجم', 'مفتوح', 'مغلق']);
  });
});

describe('import screen texts', () => {
  it('has English for every label, title and hint; column headings stay Arabic', () => {
    const texts = IMPORT_TYPES.flatMap((t) => [
      t.title,
      t.about,
      ...t.fields.flatMap((f) => [f.label, f.hint ?? '']),
    ]);
    expect(texts.filter((s) => s && !(s in en))).toEqual([]);
  });
});
