import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

type Layer = "core" | "ports" | "adapters" | "app" | "entrypoint";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const srcRoot = path.join(repoRoot, "src");

const ALLOWED_LAYERS: Record<Layer, ReadonlySet<Layer>> = {
  core: new Set(["core"]),
  ports: new Set(["core", "ports"]),
  adapters: new Set(["adapters", "ports", "core"]),
  app: new Set(["app", "ports", "core"]),
  entrypoint: new Set(["entrypoint", "app", "adapters", "ports", "core"]),
};

const ALLOWED_BUILTINS: Partial<Record<Layer, ReadonlySet<string>>> = {
  core: new Set(["node:crypto"]),
  ports: new Set(),
  app: new Set(["node:crypto", "node:path"]),
};

const NO_PROCESS_LAYERS: ReadonlySet<Layer> = new Set(["core", "ports", "app"]);

function classifyFile(absPath: string): Layer | undefined {
  const rel = path.relative(srcRoot, absPath).split(path.sep).join("/");
  if (rel.startsWith("core/")) return "core";
  if (rel.startsWith("ports/")) return "ports";
  if (rel.startsWith("adapters/")) return "adapters";
  if (rel.startsWith("app/")) return "app";
  if (rel === "cli.ts" || rel.startsWith("hooks/")) return "entrypoint";
  return undefined;
}

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results.sort();
}

interface ImportRef {
  specifier: string;
  isTypeOnly: boolean;
}

function collectImportsAndProcessReads(
  filePath: string,
  sourceText: string,
): { imports: ImportRef[]; hasProcessRead: boolean } {
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.ES2024,
    true,
    ts.ScriptKind.TS,
  );
  const imports: ImportRef[] = [];
  let hasProcessRead = false;

  function visit(node: ts.Node): void {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const isTypeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((el) => el.isTypeOnly)));
      imports.push({ specifier: node.moduleSpecifier.text, isTypeOnly });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const isTypeOnly =
        node.isTypeOnly ||
        (node.exportClause !== undefined &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((el) => el.isTypeOnly));
      imports.push({ specifier: node.moduleSpecifier.text, isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push({
        specifier: node.arguments[0].text,
        isTypeOnly: false,
      });
    } else if (ts.isIdentifier(node) && node.text === "process") {
      const parent = node.parent;
      const isGlobalObjectAccess =
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        ts.isIdentifier(parent.expression) &&
        (parent.expression.text === "globalThis" ||
          parent.expression.text === "global");
      const isPropertyName =
        (!isGlobalObjectAccess &&
          ts.isPropertyAccessExpression(parent) &&
          parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isTypeReferenceNode(parent) && parent.typeName === node);
      if (!isPropertyName) {
        hasProcessRead = true;
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { imports, hasProcessRead };
}

describe("architecture layer boundaries", () => {
  it("enforces dependency direction, Node built-in allowlists, and zero runtime deps", () => {
    const files = collectTsFiles(srcRoot);
    assert.ok(files.length > 0, "expected source files under src/");

    const violations: string[] = [];

    for (const file of files) {
      const relFile = path.relative(repoRoot, file).split(path.sep).join("/");
      const layer = classifyFile(file);
      if (!layer) {
        violations.push(`${relFile}: does not belong to a known layer`);
        continue;
      }

      const content = fs.readFileSync(file, "utf8");
      const { imports, hasProcessRead } = collectImportsAndProcessReads(
        file,
        content,
      );

      if (hasProcessRead && NO_PROCESS_LAYERS.has(layer)) {
        violations.push(
          `${relFile}: layer "${layer}" must not reference global "process"`,
        );
      }

      for (const imp of imports) {
        const spec = imp.specifier;
        if (spec.startsWith("./") || spec.startsWith("../")) {
          if (!spec.endsWith(".ts")) {
            violations.push(
              `${relFile}: relative import "${spec}" must end with ".ts"`,
            );
            continue;
          }
          const targetAbs = path.resolve(path.dirname(file), spec);
          const targetLayer = classifyFile(targetAbs);
          if (!targetLayer) {
            violations.push(
              `${relFile}: import "${spec}" resolves outside known layers`,
            );
            continue;
          }
          if (!ALLOWED_LAYERS[layer].has(targetLayer)) {
            violations.push(
              `${relFile}: layer "${layer}" cannot import from "${targetLayer}" (${spec})`,
            );
          }
          if (layer === "ports" && !imp.isTypeOnly) {
            violations.push(
              `${relFile}: layer "ports" may only use type-only imports (${spec})`,
            );
          }
        } else if (spec.startsWith("node:")) {
          const allowlist = ALLOWED_BUILTINS[layer];
          if (allowlist !== undefined && !allowlist.has(spec)) {
            violations.push(
              `${relFile}: layer "${layer}" cannot import built-in "${spec}"`,
            );
          }
        } else {
          violations.push(
            `${relFile}: third-party runtime import "${spec}" is forbidden (R1.3)`,
          );
        }
      }
    }

    assert.deepEqual(violations, []);
  });
});
