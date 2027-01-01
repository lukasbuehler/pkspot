import * as ts from "typescript";

const PLAYWRIGHT_MODULES = new Set(["@playwright/test", "playwright/test"]);
/** Both names are Playwright's own `test`; the module's default export is `test` too. */
const TEST_EXPORTS = new Set(["test", "default"]);

/**
 * The statements and calls in a file that get at Playwright's own `test`, which
 * lacks the shared fixture's Google Maps stub (see test-base.ts). `expect`,
 * other values and types may come from Playwright directly. A namespace holds
 * `test` too, so it counts whatever the file uses it for.
 */
export function unsharedTestSources(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest);
  const found: string[] = [];
  const isPlaywright = (specifier: ts.Node | undefined): boolean =>
    !!specifier && ts.isStringLiteralLike(specifier) && PLAYWRIGHT_MODULES.has(specifier.text);
  const namesTest = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>): boolean =>
    elements.some((element) => !element.isTypeOnly && TEST_EXPORTS.has((element.propertyName ?? element.name).text));

  const importsTest = (node: ts.ImportDeclaration): boolean => {
    const clause = node.importClause;
    if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword || !isPlaywright(node.moduleSpecifier)) return false;
    const bindings = clause.namedBindings;
    return !!clause.name || (!!bindings && (ts.isNamespaceImport(bindings) || namesTest(bindings.elements)));
  };
  const reExportsTest = (node: ts.ExportDeclaration): boolean => {
    if (node.isTypeOnly || !isPlaywright(node.moduleSpecifier)) return false;
    return !node.exportClause || ts.isNamespaceExport(node.exportClause) || namesTest(node.exportClause.elements);
  };
  const requiresPlaywright = (node: ts.ImportEqualsDeclaration): boolean =>
    !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference) && isPlaywright(node.moduleReference.expression);
  const loadsPlaywright = (node: ts.CallExpression): boolean =>
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
    isPlaywright(node.arguments[0]);

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) && importsTest(node)) ||
      (ts.isExportDeclaration(node) && reExportsTest(node)) ||
      (ts.isImportEqualsDeclaration(node) && requiresPlaywright(node)) ||
      (ts.isCallExpression(node) && loadsPlaywright(node))
    ) {
      found.push(node.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
