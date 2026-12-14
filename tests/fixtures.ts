import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CommandError, type RunNpm } from "../engine/npm.ts";
import {
  core,
  packages,
  type Dependencies,
  type PackageVersion,
} from "../engine/resolution.ts";

export const metadata: Record<(typeof packages)[number], PackageVersion[]> = {
  [core]: [
    {
      version: "5.10.0",
      peerDependencies: { react: "^18.0.0", "@types/react": "^18.0.0" },
    },
    { version: "7.3.0", peerDependencies: { react: "^18.0.0 || ^19.0.0" } },
  ],
  "@mui/icons-material": [
    { version: "5.11.0", peerDependencies: { [core]: "^5.0.0" } },
    { version: "7.4.0", peerDependencies: { [core]: "^7.0.0" } },
    { version: "7.5.0", peerDependencies: { [core]: "^8.0.0" } },
  ],
  react: [{ version: "18.3.0" }, { version: "19.1.0" }, { version: "19.2.0" }],
  "react-dom": [
    { version: "18.3.0", peerDependencies: { react: "^18.3.0" } },
    { version: "19.1.0", peerDependencies: { react: "^19.1.0" } },
  ],
  "@emotion/react": [{ version: "11.14.0" }],
  "@emotion/styled": [
    { version: "11.14.1", peerDependencies: { "@emotion/react": "^11.14.0" } },
  ],
  "@types/react": [
    { version: "18.3.5" },
    { version: "19.1.2" },
    { version: "20.0.0" },
  ],
  "@types/react-dom": [
    { version: "18.3.1", peerDependencies: { "@types/react": "^18.0.0" } },
    { version: "19.1.0", peerDependencies: { "@types/react": "^19.0.0" } },
  ],
};

export function fakeNpm(failInstall = false): RunNpm {
  return async (args, cwd) => {
    if (args[0] === "--version") return "11.17.0";
    if (args[0] === "view") {
      const key = args[1].replace(/@>=0\.0\.0$/, "") as keyof typeof metadata;
      return JSON.stringify(
        args[2] === "dist-tags.latest" ? "7.3.0" : metadata[key],
      );
    }
    if (!cwd) throw new Error("npm install requires an isolated directory");
    if (args[0] === "install") {
      const { dependencies, devDependencies } = JSON.parse(
        await readFile(join(cwd, "package.json"), "utf8"),
      );
      await writeFile(
        join(cwd, "package-lock.json"),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { dependencies, devDependencies },
            ...Object.fromEntries(
              Object.entries({ ...dependencies, ...devDependencies }).map(
                ([pkg, version]) => [`node_modules/${pkg}`, { version }],
              ),
            ),
          },
        }),
      );
      if (failInstall)
        throw new CommandError("NPM_ERROR", "Mock installation failed.");
      if (args.includes("--package-lock-only")) return "";
      await fixtureMui(cwd, dependencies[core]);
    } else if (args[0] !== "ci") {
      throw new Error(`Unexpected npm command ${args[0]}`);
    }
    await mkdir(join(cwd, "node_modules"), { recursive: true });
    return "";
  };
}

async function fixtureMui(cwd: string, version: string) {
  const mui = join(cwd, "node_modules", "@mui", "material");
  const styles = join(mui, "styles");
  await mkdir(styles, { recursive: true });
  await writeFile(
    join(mui, "package.json"),
    JSON.stringify({ name: core, version }),
  );
  await writeFile(
    join(styles, "index.d.ts"),
    `
    export interface ThemeOptions {
      palette?: { primary?: { main?: string }; mode?: "dark" | "light" };
      shape?: { borderRadius?: number };
      typography?: { fontFamily?: string };
      components?: { MuiButton?: {
        defaultProps?: { disableElevation?: boolean };
        styleOverrides?: { root?: Record<string, unknown> };
      } };
    }
    export function createTheme(options: ThemeOptions): object;
  `,
  );
  await writeFile(
    join(styles, "index.js"),
    `
    exports.createTheme = (options) => {
      if (options.palette?.primary?.main === "unprocessable") {
        throw new Error("unsupported color");
      }
      if (options.typography?.fontFamily === "warn") console.warn("native warning");
      return options;
    };
  `,
  );
}

export async function installComponentFixtures(
  project: string,
  dependencies: Dependencies,
) {
  const modules = join(project, "node_modules");
  for (const name of packages.filter((name) => name !== core)) {
    await mkdir(join(modules, name), { recursive: true });
    await writeFile(
      join(modules, name, "package.json"),
      JSON.stringify({ name, version: dependencies[name] }),
    );
  }
  await writeFile(
    join(modules, "@types/react", "index.d.ts"),
    `
    export function useState<T>(initializer: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void];
  `,
  );
  await writeFile(
    join(modules, "@types/react", "jsx-runtime.d.ts"),
    `
    export namespace JSX {
      interface Element { readonly element: unique symbol }
      interface ElementChildrenAttribute { children: unknown }
    }
  `,
  );
  await writeFile(
    join(modules, "@mui/material", "index.d.ts"),
    `
    import type { JSX } from "react/jsx-runtime";
    interface Base { children?: string | JSX.Element | (string | JSX.Element)[]; disabled?: boolean }
    interface ButtonProps extends Base {
      /** Visual treatment. */
      variant?: "text" | "outlined" | "contained";
      /** Use the new name. @deprecated */
      legacy?: boolean;
      onClick?: () => void;
      startIcon?: JSX.Element;
      endIcon?: JSX.Element;
      size?: number;
      sx?: Record<string, unknown>;
      value?: readonly unknown[] | null;
      title?: string;
    }
    export function Button(props: ButtonProps): JSX.Element;
    export function Button(props: ButtonProps & { href: string }): JSX.Element;
    export function Dialog(props: { open: boolean; children?: JSX.Element; onClose?: () => void }): JSX.Element;
    export function TextField(props: { value?: string; onChange?: (event: { target: { value: string } }) => void }): JSX.Element;
    export const Box: unknown;
    export type Paper = { unsupported: boolean };
  `,
  );
  const icon = join(modules, "@mui/icons-material", "Add");
  await mkdir(icon);
  await writeFile(
    join(icon, "index.d.ts"),
    `
    import type { JSX } from "react/jsx-runtime";
    export default function Add(props: { color?: "primary" | "secondary" }): JSX.Element;
  `,
  );
}
