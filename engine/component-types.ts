import { behaviorFor } from "../registry/behavior.ts";
import { join } from "node:path";
import ts from "typescript";
import {
  components,
  componentEntry,
  type ComponentEntry,
} from "../registry/components.ts";
import { CommandError } from "./npm.ts";
import type { Dependencies } from "./resolution.ts";
import {
  assertCompilerSources,
  installedPackage,
  workspaceCompiler,
} from "./workspace-types.ts";

export type Availability = "available" | "unavailable" | "unknown";

export async function inspectDeclarations(
  workspace: string,
  dependencies: Dependencies,
  entries: readonly ComponentEntry[],
  source?: ReadonlyMap<string, string>,
) {
  const file = join(workspace, "__mockup_validation__.tsx");
  const compiler = workspaceCompiler(file, ts.JsxEmit.ReactJSX);
  const packages = new Map<string, string>();
  const packageErrors = new Map<string, string>();
  const needed = new Set<keyof Dependencies>(
    entries.map((entry) => entry.package),
  );
  if (source !== undefined) {
    needed.add("react");
    needed.add("@types/react");
    const theme = compiler.pathKey(join(workspace, "src", "theme.ts"));
    if ([...source.keys()].some((name) => compiler.pathKey(name) === theme))
      needed.add("@mui/material");
  }
  await Promise.all(
    [...needed].map(async (name) => {
      try {
        packages.set(
          name,
          await installedPackage(workspace, name, dependencies[name]),
        );
      } catch (error) {
        packageErrors.set(name, String(error));
      }
    }),
  );
  if (source !== undefined) {
    const reactTypes = packages.get("@types/react");
    if (
      !packages.has("react") ||
      !reactTypes ||
      !(
        await Promise.all(
          [...source.keys()]
            .filter((path) => path.endsWith(".tsx"))
            .map((path) =>
              compiler.resolvesLocalDeclaration(
                "react/jsx-runtime",
                reactTypes,
                path,
              ),
            ),
        )
      ).every(Boolean)
    ) {
      throw new CommandError(
        "SPEC_ENVIRONMENT",
        "Cannot resolve the workspace's pinned React JSX declarations. Restore workspace dependencies.",
        packageErrors.get("react") ?? packageErrors.get("@types/react"),
      );
    }
  }

  const modules = [...new Set(entries.map((entry) => entry.module))];
  const program = compiler.program(
    source ??
      modules
        .map(
          (module, index) =>
            `import * as Module${index} from ${JSON.stringify(module)};`,
        )
        .join("\n"),
  );
  assertCompilerSources(program, "SPEC_ENVIRONMENT");
  const checker = program.getTypeChecker();
  const symbols = new Map<string, Map<string, ts.Symbol>>();
  const input = program.getSourceFile(file);
  const inputs =
    source === undefined
      ? input
        ? [input]
        : []
      : [...source.keys()].flatMap((name) => program.getSourceFile(name) ?? []);
  const badModules = new Set<string>();
  const packageByModule = new Map(
    entries.map((entry) => [entry.module, entry.package]),
  );
  await Promise.all(
    inputs.flatMap((input) =>
      input.statements.filter(ts.isImportDeclaration).map(async (statement) => {
        if (!ts.isStringLiteral(statement.moduleSpecifier)) return;
        const name = statement.moduleSpecifier.text;
        const pkg =
          name === "@mui/material/styles"
            ? "@mui/material"
            : packageByModule.get(name);
        if (!pkg) return;
        const folder = packages.get(pkg);
        if (
          !folder ||
          !(await compiler.resolvesLocalDeclaration(
            name,
            folder,
            input.fileName,
          ))
        ) {
          badModules.add(name);
          return;
        }
        if (symbols.has(name)) return;
        const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
        if (!module) return;
        symbols.set(
          name,
          new Map(
            checker
              .getExportsOfModule(module)
              .map((symbol) => [symbol.getName(), symbol]),
          ),
        );
      }),
    ),
  );
  if (badModules.has("@mui/material/styles")) {
    throw new CommandError(
      "SPEC_ENVIRONMENT",
      "Cannot resolve the workspace's pinned MUI theme declarations.",
    );
  }

  function status(entry: ComponentEntry): {
    availability: Availability;
    symbol?: ts.Symbol;
    reason?: string;
  } {
    const packageError = packageErrors.get(entry.package);
    if (packageError) return { availability: "unknown", reason: packageError };
    if (badModules.has(entry.module))
      return entry.package === "@mui/icons-material"
        ? {
            availability: "unavailable",
            reason: "No local icon declaration for this module.",
          }
        : {
            availability: "unknown",
            reason: "Cannot resolve local MUI declarations.",
          };
    const exports = symbols.get(entry.module);
    if (!exports)
      return { availability: "unknown", reason: "Cannot read module exports." };
    const exported = exports.get(entry.exportName);
    const symbol =
      exported && exported.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(exported)
        : exported;
    if (!symbol || !(symbol.flags & ts.SymbolFlags.Value)) {
      return {
        availability: "unavailable",
        reason: "No matching value export in the installed declarations.",
      };
    }
    return { availability: "available", symbol };
  }
  return { program, checker, input, status, pathKey: compiler.pathKey };
}

function literal(
  type: ts.Type,
  checker: ts.TypeChecker,
): string | number | boolean | undefined {
  if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
  if (type.flags & ts.TypeFlags.BooleanLiteral)
    return checker.typeToString(type) === "true";
}

function primitive(type: ts.Type): string | undefined {
  if (type.flags & ts.TypeFlags.StringLike) return "string";
  if (type.flags & ts.TypeFlags.NumberLike) return "number";
  if (type.flags & ts.TypeFlags.BooleanLike) return "boolean";
  if (type.flags & ts.TypeFlags.Null) return "null";
}

function advisoryProps(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  input: ts.SourceFile | undefined,
) {
  const location = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? input;
  if (!location) return { status: "unknown" as const };
  const component = checker.getTypeOfSymbolAtLocation(symbol, location);
  const signatures = [
    ...component.getCallSignatures(),
    ...component.getConstructSignatures(),
  ];
  const candidates = signatures.flatMap((signature) => {
    const parameter = signature.getParameters()[0];
    return parameter
      ? [
          checker.getTypeOfSymbolAtLocation(
            parameter,
            parameter.valueDeclaration ?? location,
          ),
        ]
      : [];
  });
  const found = new Map<string, { symbols: ts.Symbol[]; mui: boolean }>();
  for (const candidate of candidates) {
    for (const prop of checker.getPropertiesOfType(candidate)) {
      const name = prop.getName();
      if (["key", "ref", "children"].includes(name)) continue;
      const group = found.get(name) ?? { symbols: [], mui: false };
      group.symbols.push(prop);
      group.mui ||=
        prop.declarations?.some((declaration) =>
          declaration
            .getSourceFile()
            .fileName.replaceAll("\\", "/")
            .includes("/@mui/"),
        ) ?? false;
      found.set(name, group);
    }
  }
  if (!found.size) return { status: "unknown" as const };
  const limit = 45;
  const properties = [...found]
    .sort(
      ([a, first], [b, second]) =>
        Number(second.mui) - Number(first.mui) || (a < b ? -1 : Number(a > b)),
    )
    .slice(0, limit)
    .map(([name, { symbols }]) => {
      const types = symbols
        .flatMap((prop) => {
          const type = checker.getTypeOfSymbolAtLocation(
            prop,
            prop.valueDeclaration ?? prop.declarations?.[0] ?? location,
          );
          return type.isUnion() ? type.types : [type];
        })
        .filter((type) => !(type.flags & ts.TypeFlags.Undefined));
      const primitives = types.map(primitive);
      const values = types.map((type) => literal(type, checker));
      const description = symbols
        .map((prop) =>
          ts.displayPartsToString(prop.getDocumentationComment(checker)),
        )
        .find(Boolean);
      return {
        name,
        required:
          symbols.length === candidates.length &&
          symbols.every((prop) => !(prop.flags & ts.SymbolFlags.Optional)),
        types:
          types.length && primitives.every((type) => type !== undefined)
            ? [...new Set(primitives)]
            : undefined,
        literals:
          types.length &&
          values.every((value) => value !== undefined) &&
          new Set(values).size <= 20
            ? [...new Set(values)]
            : undefined,
        description: description?.slice(0, 300),
        deprecated:
          symbols.some((prop) =>
            prop.getJsDocTags(checker).some((tag) => tag.name === "deprecated"),
          ) || undefined,
      };
    });
  return {
    status: "extracted" as const,
    discovered: found.size,
    truncated: found.size > limit,
    properties,
  };
}

export async function listComponents(
  workspace: string,
  dependencies: Dependencies,
) {
  const model = await inspectDeclarations(workspace, dependencies, components);
  return {
    muiVersion: dependencies["@mui/material"],
    icons: {
      namespace: "icon:<ExportName>",
      version: dependencies["@mui/icons-material"],
      inspection: "on-demand",
    },
    components: components.map((entry) => ({
      id: entry.id,
      category: entry.category,
      support: entry.support,
      availability: model.status(entry).availability,
    })),
  };
}

export async function inspectComponent(
  workspace: string,
  dependencies: Dependencies,
  id: string,
) {
  const entry = componentEntry(id);
  if (!entry)
    throw new CommandError(
      "COMPONENT_UNKNOWN",
      `Component "${id}" is not registered.`,
    );
  const model = await inspectDeclarations(workspace, dependencies, [entry]);
  const { availability, symbol, reason } = model.status(entry);
  const interactions = behaviorFor(id);
  return {
    ...entry,
    version: dependencies[entry.package],
    interactions,
    interactionSupport: interactions
      ? interactions.limitations
        ? "partial"
        : "supported"
      : undefined,
    availability,
    reason,
    metadata: symbol
      ? advisoryProps(symbol, model.checker, model.input)
      : { status: availability === "unavailable" ? "unavailable" : "unknown" },
  };
}
