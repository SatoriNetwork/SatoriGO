/**
 * The phone app is not a browser and not a computer: no sentence a person can meet there may
 * say it is. A screen that means "where this wallet is" gives both wordings to `inApp`.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const OF_A_COMPUTER = /\b(this computer|this browser|chrome profile|browser profile|by the browser|a browser can|browser total|this window|another window)\b/i;
// The window-mode setting (side panel or popup) is not offered in the app.
const NOT_IN_THE_APP = /side panel|popup/i;

const screens = fileURLToPath(new URL('../screens', import.meta.url));

/** Every sentence of a screen that speaks of a computer and is not `inApp`'s extension wording. */
function computerWords(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const text = node.text.replace(/\s+/g, ' ').trim();
      const call = node.parent;
      const forTheExtension =
        ts.isCallExpression(call) && call.expression.getText() === 'inApp' && call.arguments[1] === node;
      if (OF_A_COMPUTER.test(text) && !NOT_IN_THE_APP.test(text) && !forTheExtension) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('what a screen of the phone app says', () => {
  it('never calls the phone a browser or a computer', () => {
    const files = readdirSync(screens, { recursive: true, encoding: 'utf8' }).filter(
      (name) => name.endsWith('.tsx') && !name.endsWith('.test.tsx'),
    );
    expect(files.length).toBeGreaterThan(10);
    expect(files.flatMap((name) => computerWords(`${screens}/${name}`))).toEqual([]);
  });
});
