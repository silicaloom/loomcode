import { posix } from "node:path";
import ts from "typescript";

export type Layer = "core" | "ports" | "adapters" | "app" | "host" | "entrypoint";

export interface Violation {
  file: string;
  rule: string;
  detail: string;
}

interface ModuleReference {
  specifier: string;
  typeOnly: boolean;
}

const SOURCE_EXTENSIONS = [".ts"];

export function layerOf(file: string): Layer | null {
  if (file === "src/cli.ts" || file.startsWith("src/hooks/claude-code/")) return "entrypoint";
  if (file.startsWith("src/core/")) return "core";
  if (file.startsWith("src/ports/")) return "ports";
  if (file.startsWith("src/adapters/")) return "adapters";
  if (file.startsWith("src/app/")) return "app";
  if (file.startsWith("src/hosts/")) return "host";
  return null;
}

function collectReferences(
  fileName: string,
  text: string,
): {
  references: ModuleReference[];
  usesProcess: boolean;
} {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const references: ModuleReference[] = [];
  let usesProcess = false;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      let typeOnly = clause?.isTypeOnly === true;
      if (clause?.isTypeOnly !== true && clause !== undefined) {
        const bindings: ts.Node[] = [];
        if (clause.name !== undefined) bindings.push(clause.name);
        if (clause.namedBindings !== undefined) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            bindings.push(clause.namedBindings);
          } else {
            bindings.push(...clause.namedBindings.elements);
          }
        }
        typeOnly =
          bindings.length > 0 &&
          bindings.every((binding) => "isTypeOnly" in binding && binding.isTypeOnly === true);
      }
      references.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      references.push({
        specifier: node.moduleSpecifier.text,
        typeOnly: node.isTypeOnly,
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression !== undefined &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      references.push({
        specifier: node.moduleReference.expression.text,
        typeOnly: node.isTypeOnly,
      });
    } else if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        references.push({
          specifier: (node.arguments[0] as ts.StringLiteral).text,
          typeOnly: false,
        });
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        references.push({
          specifier: (node.arguments[0] as ts.StringLiteral).text,
          typeOnly: false,
        });
      }
    }
    if (ts.isIdentifier(node) && node.text === "process") {
      usesProcess = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { references, usesProcess };
}

const ALLOWED_TARGETS: Record<Layer, ReadonlySet<Layer>> = {
  core: new Set(["core"]),
  ports: new Set(["core"]),
  adapters: new Set(["ports", "core"]),
  app: new Set(["app", "ports", "core"]),
  host: new Set(["ports", "core"]),
  entrypoint: new Set(["app", "ports", "core", "adapters", "host"]),
};

const ALLOWED_NODE_BUILTINS: Record<Layer, ReadonlySet<string> | "any" | "none"> = {
  core: new Set(["node:crypto"]),
  ports: "none",
  adapters: "any",
  app: "none",
  host: "any",
  entrypoint: "any",
};

const PROCESS_FORBIDDEN: ReadonlySet<Layer> = new Set(["core", "ports", "adapters", "app", "host"]);

export function validateSourceFiles(files: ReadonlyMap<string, string>): Violation[] {
  const violations: Violation[] = [];
  for (const [file, text] of files) {
    const layer = layerOf(file);
    if (layer === null) {
      violations.push({ file, rule: "unknown-layer", detail: "not under a known src layer" });
      continue;
    }
    const { references, usesProcess } = collectReferences(file, text);
    if (usesProcess && PROCESS_FORBIDDEN.has(layer)) {
      violations.push({ file, rule: "process-usage", detail: "layer must not read process" });
    }

    for (const reference of references) {
      const { specifier, typeOnly } = reference;
      if (specifier.startsWith("node:")) {
        const allowed = ALLOWED_NODE_BUILTINS[layer];
        if (allowed === "none") {
          violations.push({
            file,
            rule: "node-builtin",
            detail: `${layer} may not import ${specifier}`,
          });
        } else if (allowed !== "any" && !allowed.has(specifier)) {
          violations.push({
            file,
            rule: "node-builtin",
            detail: `${layer} may not import ${specifier}`,
          });
        }
        continue;
      }

      if (!specifier.startsWith(".")) {
        violations.push({
          file,
          rule: "runtime-dependency",
          detail: `bare import ${specifier}`,
        });
        continue;
      }

      if (!SOURCE_EXTENSIONS.some((ext) => specifier.endsWith(ext))) {
        violations.push({
          file,
          rule: "explicit-extension",
          detail: `${specifier} must end in .ts`,
        });
      }

      const target = posix.normalize(posix.join(posix.dirname(file), specifier));
      if (!target.startsWith("src/")) {
        violations.push({ file, rule: "outside-src", detail: `import ${specifier}` });
        continue;
      }

      const targetLayer = layerOf(target);
      if (targetLayer === null) {
        violations.push({
          file,
          rule: "unknown-target",
          detail: `${specifier} resolves to ${target}`,
        });
        continue;
      }
      if (!ALLOWED_TARGETS[layer].has(targetLayer)) {
        violations.push({
          file,
          rule: "layer-dependency",
          detail: `${layer} must not import ${targetLayer} (${specifier})`,
        });
      }
      if (layer === "ports" && targetLayer === "core" && !typeOnly) {
        violations.push({
          file,
          rule: "ports-type-only",
          detail: `ports may only type-import core (${specifier})`,
        });
      }
    }
  }
  return violations;
}
