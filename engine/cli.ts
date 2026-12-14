import { isSystemFailure } from "./system-errors.ts";
import type { ExportMode } from "./export-source.ts";
import { CommandError, runNpm } from "./npm.ts";
import { RenderError } from "./browser-render.ts";
import { SpecError } from "./mockup.ts";
import { resolveWorkspaceDependencies, Workspaces } from "./workspaces.ts";

const help = `Usage: npm run cli -- [command]

Commands:
  help, --help, -h                Show this help
  resolve [--mui <selector>]      Resolve exact dependencies without saving a workspace
  init <name> [--mui <selector>]   Create and install an isolated workspace
  list                            List initialized workspaces
  inspect <name>                   Read workspace metadata
  restore <name>                   Install from the existing lockfile
  theme inspect <name>             Inspect theme configuration and source status
  theme validate <name> --file <path>
  theme apply <name> --file <path>
  theme reset <name>
  theme generate <name>
  component list <name>
  component inspect <name> <component-id>
  spec outline <name>
  spec inspect <name> [--screen <id> | --node <id>]
  spec validate <name> --file <path>
  spec create <name> --file <path>
  revision init <name>
  revision preview <name> --file <path>
  revision apply <name> --file <path>
  revision history <name>
  revision inspect <name> --revision <id>
  revision diff <name> --from <id> --to <id>
  revision restore <name> --revision <id>
  revision undo <name>
  revision recover <name>
  generate <name> [--force]
  generation inspect <name>
  render setup <name>
  render <name> [--screen <id>] [--scenario <id>] [--full-page] [--no-instrument]
  render inspect <name>
  preview <name> --screen <id> [--scenario <id>]
  export preview <name> [--mode application|components] [--entry-screen <id> | --screen <id>]
  export <name> --output <directory> [--mode application|components] [--entry-screen <id> | --screen <id>]

Selectors: major, exact stable version, or latest (default).
Set MUI_WORKSPACES_DIR to override the default workspaces/ directory.
Command results are JSON on stdout. Errors are JSON on stderr.
`;

function usage(message: string): never {
  throw new CommandError("USAGE", `${message} Run the help command for usage.`);
}

function muiOption(args: string[]): string {
  if (!args.length) return "latest";
  if (args.length === 2 && args[0] === "--mui") return args[1];
  return usage("Expected --mui <selector>.");
}

async function untilInterrupted<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    return await operation(controller.signal);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

function renderOptions(args: string[]) {
  let screen: string | undefined;
  let scenario: string | undefined;
  let fullPage = false;
  let instrument = true;
  while (args.length) {
    const option = args.shift();
    if (
      option === "--screen" &&
      screen === undefined &&
      args[0] &&
      !args[0].startsWith("--")
    )
      screen = args.shift();
    else if (
      option === "--scenario" &&
      scenario === undefined &&
      args[0] &&
      !args[0].startsWith("--")
    )
      scenario = args.shift();
    else if (option === "--full-page" && !fullPage) fullPage = true;
    else if (option === "--no-instrument" && instrument) instrument = false;
    else usage("Invalid or duplicate render option.");
  }
  if (scenario && !screen) usage("--scenario requires --screen.");
  return { screen, scenario, fullPage, instrument };
}

function exportOptions(args: string[]): {
  mode: ExportMode;
  entryScreen?: string;
  screen?: string;
  output?: string;
} {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (
      !["--mode", "--entry-screen", "--screen", "--output"].includes(flag) ||
      values.has(flag) ||
      !value ||
      value.startsWith("--")
    ) {
      usage("Invalid or duplicate export option.");
    }
    values.set(flag, value);
  }
  const mode = values.get("--mode") ?? "application";
  if (mode !== "application" && mode !== "components")
    usage("Export mode must be application or components.");
  return {
    mode,
    entryScreen: values.get("--entry-screen"),
    screen: values.get("--screen"),
    output: values.get("--output"),
  };
}

async function main([command, ...args]: string[]): Promise<void> {
  if (
    command === undefined ||
    (["help", "--help", "-h"].includes(command) && !args.length)
  ) {
    process.stdout.write(help);
    return;
  }
  const workspaces = new Workspaces(
    process.env.MUI_WORKSPACES_DIR || "workspaces",
    runNpm,
  );
  let result: unknown;
  switch (command) {
    case "resolve": {
      const requestedMui = muiOption(args);
      const dependencies = await resolveWorkspaceDependencies(
        requestedMui,
        runNpm,
      );
      result = {
        requestedMui,
        resolvedMui: dependencies["@mui/material"],
        dependencies,
      };
      break;
    }
    case "init":
      if (!args.length) usage("init requires a workspace name.");
      result = await workspaces.init(args[0], muiOption(args.slice(1)));
      break;
    case "theme": {
      const [action, name, ...options] = args;
      if (!name) usage("theme requires an action and workspace name.");
      if (action === "validate" || action === "apply") {
        if (options.length !== 2 || options[0] !== "--file" || !options[1])
          usage("Expected --file <path>.");
        result = await workspaces.theme(name, { action, file: options[1] });
      } else if (
        (action === "inspect" || action === "reset" || action === "generate") &&
        !options.length
      ) {
        result = await workspaces.theme(name, { action });
      } else {
        usage("Invalid theme command.");
      }
      break;
    }
    case "component": {
      const [action, name, id, ...extra] = args;
      if (
        !name ||
        extra.length ||
        (action === "list" ? id !== undefined : action !== "inspect" || !id)
      ) {
        usage(
          "Expected component list <name> or component inspect <name> <component-id>.",
        );
      }
      result = await workspaces.component(name, id);
      break;
    }
    case "spec": {
      const [action, name, ...options] = args;
      if (!name) usage("spec requires an action and workspace name.");
      if (action === "inspect" && !options.length) {
        result = await workspaces.spec(name, { action });
      } else if (
        action === "inspect" &&
        options.length === 2 &&
        (options[0] === "--screen" || options[0] === "--node") &&
        options[1]
      ) {
        result = await workspaces.spec(name, {
          action,
          ...(options[0] === "--screen"
            ? { screen: options[1] }
            : { node: options[1] }),
        });
      } else if (action === "outline" && !options.length) {
        result = await workspaces.spec(name, { action });
      } else if (
        (action === "validate" || action === "create") &&
        options.length === 2 &&
        options[0] === "--file" &&
        options[1]
      ) {
        result = await workspaces.spec(name, { action, file: options[1] });
      } else {
        usage(
          "Expected spec inspect <name> or spec validate/create <name> --file <path>.",
        );
      }
      break;
    }
    case "revision": {
      const [action, name, ...options] = args;
      if (!name) usage("revision requires a workspace name.");
      if (
        (action === "init" ||
          action === "history" ||
          action === "undo" ||
          action === "recover") &&
        !options.length
      ) {
        result = await workspaces.revision(name, { action });
      } else if (
        (action === "preview" || action === "apply") &&
        options.length === 2 &&
        options[0] === "--file" &&
        options[1]
      ) {
        result = await workspaces.revision(name, { action, file: options[1] });
      } else if (
        (action === "inspect" || action === "restore") &&
        options.length === 2 &&
        options[0] === "--revision" &&
        options[1]
      ) {
        result = await workspaces.revision(name, { action, id: options[1] });
      } else if (
        action === "diff" &&
        options.length === 4 &&
        options[0] === "--from" &&
        options[2] === "--to" &&
        options[1] &&
        options[3]
      ) {
        result = await workspaces.revision(name, {
          action,
          from: options[1],
          to: options[3],
        });
      } else usage("Invalid revision command or options.");
      break;
    }
    case "generate": {
      const [name, force, ...extra] = args;
      if (!name || (force && force !== "--force") || extra.length)
        usage("Expected generate <name> [--force].");
      result = await workspaces.generation(name, {
        action: "generate",
        force: force === "--force",
      });
      break;
    }
    case "generation":
      if (args.length !== 2 || args[0] !== "inspect")
        usage("Expected generation inspect <name>.");
      result = await workspaces.generation(args[1], { action: "inspect" });
      break;
    case "render": {
      const [name, ...options] = args;
      if (!name) usage("render requires a workspace name.");
      if (name === "setup" || name === "inspect") {
        if (options.length !== 1)
          usage(`render ${name} requires one workspace name.`);
        result = await workspaces.rendering(options[0], { action: name });
      } else {
        const settings = renderOptions(options);
        result = await untilInterrupted((signal) =>
          workspaces.rendering(name, { action: "render", ...settings, signal }),
        );
      }
      break;
    }
    case "preview": {
      const [name, ...options] = args;
      if (!name) usage("preview requires a workspace name.");
      const { screen, scenario, fullPage, instrument } = renderOptions(options);
      if (!screen || fullPage || !instrument)
        usage("Expected preview <name> --screen <id> [--scenario <id>].");
      await untilInterrupted((signal) =>
        workspaces.rendering(name, {
          action: "preview",
          screen,
          scenario,
          signal,
          report: (url) =>
            process.stdout.write(
              JSON.stringify({ status: "serving", url }) + "\n",
            ),
        }),
      );
      return;
    }
    case "export": {
      const preview = args[0] === "preview";
      const [name, ...rest] = preview ? args.slice(1) : args;
      if (!name) usage("export requires a workspace name.");
      const { output, ...options } = exportOptions(rest);
      if ((preview && output) || (!preview && !output))
        usage("Use --output only with actual export.");
      result = await workspaces.export(
        name,
        preview
          ? { action: "preview", ...options }
          : { action: "write", output: output!, ...options },
      );
      break;
    }
    case "list":
      if (args.length) usage("list takes no arguments.");
      result = await workspaces.list();
      break;
    case "inspect":
    case "restore":
      if (args.length !== 1) usage(`${command} requires one workspace name.`);
      result =
        command === "inspect"
          ? await workspaces.inspect(args[0])
          : await workspaces.restore(args[0]);
      break;
    default:
      usage(`Unknown command "${command}".`);
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const code =
    error instanceof CommandError
      ? error.code
      : isSystemFailure(error)
        ? ((error as NodeJS.ErrnoException).code ?? "SYSTEM_ERROR")
        : "SYSTEM_ERROR";
  const message = error instanceof Error ? error.message : String(error);
  const detail = error instanceof CommandError ? error.detail : undefined;
  const diagnostics =
    error instanceof SpecError || error instanceof RenderError
      ? error.diagnostics
      : undefined;
  process.stderr.write(
    JSON.stringify({ error: { code, message, detail, diagnostics } }) + "\n",
  );
  process.exitCode = ["USAGE", "INVALID_NAME", "INVALID_SELECTOR"].includes(
    code,
  )
    ? 2
    : 1;
});
