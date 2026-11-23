import ts from "typescript";

/** Inspect authored code, including aliases, without matching comments or regexes. */
export function rawSqlProblems(code: string, { expressions = false, migrationRunner = false } = {}) {
  const source = ts.createSourceFile("source.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const problems: string[] = [];
  const query =
    /^\s*(SELECT\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|UPDATE\s+[\w`".]+\s+SET\b|DELETE\s+FROM\b|CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW)\b|ALTER\s+TABLE\b|DROP\s+(?:TABLE|INDEX|VIEW)\b|PRAGMA\b|WITH\b[\s\S]+\bAS\s*\()/i;
  const report = (node: ts.Node, reason: string) =>
    problems.push(`line ${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${reason}`);
  // Names bound to a regular expression literal (`const PATTERN = /…/`): their
  // .exec() is parsing text, not a database call.
  const regexNames = new Set<string>();
  const collect = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isRegularExpressionLiteral(node.initializer) &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    )
      regexNames.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith("drizzle-orm")) {
      const bindings = node.importClause?.namedBindings;
      if (
        !expressions &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.some((item) => (item.propertyName ?? item.name).text === "sql")
      )
        report(node, "use Drizzle builders instead of importing sql");
    }
    if (ts.isTaggedTemplateExpression(node) && !expressions) {
      const tag = node.tag;
      if ((ts.isIdentifier(tag) && tag.text === "sql") || (ts.isPropertyAccessExpression(tag) && tag.name.text === "sql"))
        report(node, "use Drizzle builders instead of SQL templates");
    }
    if (ts.isCallExpression(node)) {
      const call = node.expression;
      const method = ts.isPropertyAccessExpression(call)
        ? call.name.text
        : ts.isElementAccessExpression(call) && ts.isStringLiteral(call.argumentExpression)
          ? call.argumentExpression.text
          : undefined;
      if (method === "prepare" || method === "raw") report(node, "raw database calls are forbidden");
      // The harness may execute only the checked-in migration files. Regex
      // .exec() calls are ordinary parsing, not database calls.
      if (method === "exec" && !(migrationRunner && node.getText(source) === "d1.exec(statements)")) {
        const receiver = ts.isPropertyAccessExpression(call) ? call.expression : undefined;
        const unwrapped = receiver && ts.isParenthesizedExpression(receiver) ? receiver.expression : receiver;
        const regex =
          unwrapped && (ts.isRegularExpressionLiteral(unwrapped) || (ts.isIdentifier(unwrapped) && regexNames.has(unwrapped.text)));
        if (!regex) report(node, "execute generated migrations through the existing runner; use Drizzle for queries");
      }
    }
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && query.test(node.text))
      report(node, "hand-written SQL text is forbidden");
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}
