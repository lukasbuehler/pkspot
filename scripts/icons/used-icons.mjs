/**
 * Finds every Material Symbols name the app can draw, so a test can compare
 * them with the lists the icon fonts are built from. An icon that is not on
 * the list shows its name as clipped text instead.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseTemplate, RecursiveAstVisitor, TmplAstRecursiveVisitor, tmplAstVisitAll } from "@angular/compiler";
import ts from "typescript";

const ICON_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)*$/u;
// `icon`, `resolvedIcon`, `typeIcons`, `iconName`, `getIcon`, `AMENITY_ICONS`.
// Not `iconic`, `iconUrl` or `iconSize`.
const ICON_IDENTIFIER = /(?:^icons?|Icons?|_ICONS?|^ICONS?)(?:Names?|_NAMES?|Map|_MAP|For[A-Z]\w*|By[A-Z]\w*|_BY_\w+)?$/u;

// Calls whose result is made of their arguments, unlike `eventIcon("other")`.
const PASSES_VALUE = /^(?:signal|computed|input|model|linkedSignal|Map|Set|Object\.freeze)$/u;

const isIconIdentifier = (name) => ICON_IDENTIFIER.test(name);

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (/\.(?:spec|d)\.ts$/u.test(entry.name)) return [];
    return /\.(?:ts|html)$/u.test(entry.name) ? [path] : [];
  });
}

const OUTLINE_CLASS = "material-symbols-rounded-outline";

/** Reads the string literals an Angular expression can produce. */
class ResultLiterals extends RecursiveAstVisitor {
  literals = [];
  visitConditional(ast) {
    this.visit(ast.trueExp);
    this.visit(ast.falseExp);
  }
  visitBinary(ast) {
    if (ast.operation === "||" || ast.operation === "??") {
      this.visit(ast.left);
      this.visit(ast.right);
    } else if (ast.operation === "&&") this.visit(ast.right);
  }
  visitCall() {}
  visitSafeCall() {}
  visitKeyedRead() {}
  visitPipe(ast) {
    this.visit(ast.exp);
  }
  visitLiteralPrimitive(ast) {
    if (typeof ast.value === "string") this.literals.push(ast.value);
  }
}

function expressionLiterals(ast) {
  const visitor = new ResultLiterals();
  visitor.visit(ast);
  return visitor.literals;
}

/** @returns {{ name: string, offset: number, outlined?: boolean }[]} */
export function iconsInTemplate(template, path = "template.html") {
  const found = [];
  const add = (value, span, outlined = false) => {
    const name = value.trim();
    if (name) found.push({ name, offset: span.start.offset, outlined });
  };
  const { nodes, errors } = parseTemplate(template, path, { preserveWhitespaces: false });
  if (errors?.length) throw new Error(`${path}: ${errors[0].msg}`);

  class IconText extends TmplAstRecursiveVisitor {
    constructor(outlined) {
      super();
      this.outlined = outlined;
    }
    visitText(text) {
      add(text.value, text.sourceSpan, this.outlined);
    }
    visitBoundText(text) {
      const { strings, expressions } = text.value.ast;
      for (const value of strings) add(value, text.sourceSpan, this.outlined);
      for (const expression of expressions) {
        for (const value of expressionLiterals(expression)) add(value, text.sourceSpan, this.outlined);
      }
    }
  }
  class Icons extends TmplAstRecursiveVisitor {
    visitElement(element) {
      for (const attribute of element.attributes) {
        if (isIconIdentifier(attribute.name)) add(attribute.value, attribute.sourceSpan);
      }
      for (const input of element.inputs) {
        if (!isIconIdentifier(input.name)) continue;
        for (const value of expressionLiterals(input.value.ast)) add(value, input.sourceSpan);
      }
      const classes = element.attributes.find(({ name }) => name === "class")?.value.split(/\s+/u) ?? [];
      if (element.name === "mat-icon" || classes.includes("material-symbols-rounded")) {
        const outlined = classes.includes(OUTLINE_CLASS) || element.inputs.some(({ name }) => name === OUTLINE_CLASS);
        tmplAstVisitAll(new IconText(outlined), element.children);
      }
      super.visitElement(element);
    }
  }
  tmplAstVisitAll(new Icons(), nodes);
  return found;
}

const nameOf = (node) =>
  node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isPrivateIdentifier(node.name))
    ? node.name.text.replace(/^#/u, "")
    : "";

/** @returns {{ name: string, offset: number }[]} */
export function iconsInTypeScript(source, path = "source.ts") {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const add = (node) => {
    if (ICON_NAME.test(node.text)) found.push({ name: node.text, offset: node.getStart(file) });
  };

  // Follows the parts of an expression that can become its value.
  const collect = (node) => {
    if (!node) return;
    if (ts.isStringLiteralLike(node)) add(node);
    else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(collect);
    else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      const fallback = operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken;
      if (fallback) collect(node.left);
      if (fallback || operator === ts.SyntaxKind.AmpersandAmpersandToken) collect(node.right);
    } else if (ts.isObjectLiteralExpression(node)) {
      const properties = node.properties.filter(ts.isPropertyAssignment);
      // `{ icon: "map", tone: "live" }` names its icon; `{ map: "terrain" }` is a lookup table.
      const named = properties.filter((property) => isIconIdentifier(nameOf(property)));
      for (const property of named.length ? named : properties) collect(property.initializer);
    } else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(collect);
    else if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && PASSES_VALUE.test(node.expression.getText(file))) {
      node.arguments?.forEach(collect);
    }
    else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) collectReturns(node.body);
    else if (
      ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
    ) collect(node.expression);
    else if (ts.isElementAccessExpression(node)) collect(node.expression);
  };
  const collectReturns = (body) => {
    if (!body) return;
    if (!ts.isBlock(body)) return collect(body);
    const visit = (node) => {
      if (ts.isReturnStatement(node)) collect(node.expression);
      else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
    };
    visit(body);
  };

  const visit = (node) => {
    if (
      (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) || ts.isParameter(node)) &&
      isIconIdentifier(nameOf(node))
    ) collect(node.initializer);
    else if (
      (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isGetAccessor(node)) &&
      isIconIdentifier(nameOf(node))
    ) collectReturns(node.body);
    else if (
      ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) && isIconIdentifier(node.left.name.text)
    ) collect(node.right);
    else if (
      ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      /^(?:push|set|add)$/u.test(node.expression.name.text) &&
      isIconIdentifier(node.expression.expression.getText(file).split(".").at(-1))
    ) node.arguments.forEach(collect);
    if (
      ts.isPropertyAssignment(node) && nameOf(node) === "template" && ts.isStringLiteralLike(node.initializer)
    ) {
      const start = node.initializer.getStart(file) + 1;
      for (const icon of iconsInTemplate(node.initializer.text, path)) {
        found.push({ ...icon, offset: start + icon.offset });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  // An icon in a nested object is reached from both its own key and the outer one.
  return [...new Map(found.map((icon) => [icon.offset, icon])).values()];
}

export const ICON_LISTS = {
  filled: "src/assets/fonts/icons_list.txt",
  outlined: "src/assets/fonts/icons_outline_list.txt",
};

/** The names on one font list; `root` is the repository folder. */
export function listedIcons(list, root) {
  return readFileSync(join(root, ICON_LISTS[list]), "utf8")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

/**
 * Icons used in `src/` that a font list does not have, with the places
 * that use them. Every icon belongs on the filled list. Icons drawn with the
 * outline class, and `*_border` names, which the app outlines by their suffix,
 * belong on the outlined list too.
 */
export function unlistedIcons(root) {
  const listed = { filled: new Set(listedIcons("filled", root)), outlined: new Set(listedIcons("outlined", root)) };
  const unlisted = { filled: new Map(), outlined: new Map() };
  for (const path of sourceFiles(join(root, "src"))) {
    const source = readFileSync(path, "utf8");
    const found = path.endsWith(".html") ? iconsInTemplate(source, path) : iconsInTypeScript(source, path);
    for (const { name, offset, outlined } of found) {
      for (const list of outlined || name.endsWith("_border") ? ["filled", "outlined"] : ["filled"]) {
        if (listed[list].has(name)) continue;
        const places = unlisted[list].get(name) ?? [];
        places.push(`${relative(root, path)}:${source.slice(0, offset).split("\n").length}`);
        unlisted[list].set(name, places);
      }
    }
  }
  return { filled: Object.fromEntries(unlisted.filled), outlined: Object.fromEntries(unlisted.outlined) };
}
