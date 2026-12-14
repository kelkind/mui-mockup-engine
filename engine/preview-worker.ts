import type { Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describeFailure } from "./system-errors.ts";

type Serving = { httpServer: Server; close(): Promise<void> };
type WorkspaceVite = {
  build(config: object): Promise<unknown>;
  preview(config: object): Promise<Serving>;
};

const [temporary, entry] = process.argv.slice(2);
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
let serving: Serving | undefined;
let stopping = false;

async function stop() {
  if (stopping) return;
  stopping = true;
  try {
    serving?.httpServer.closeAllConnections();
    await serving?.close();
  } finally {
    process.exit(0);
  }
}

process.once("SIGTERM", () => {
  void stop();
});
process.once("disconnect", () => {
  void stop();
});

try {
  const vite: WorkspaceVite = await import(pathToFileURL(entry).href);
  const config = {
    root: temporary,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "silent",
    cacheDir: join(temporary, ".vite-cache"),
    css: { postcss: { plugins: [] } },
    oxc: { jsx: { runtime: "automatic" } },
    build: { outDir: "dist", sourcemap: false, reportCompressedSize: false },
    preview: {
      host: "127.0.0.1",
      port: 0,
      strictPort: true,
      cors: false,
      headers: {
        "Content-Security-Policy": csp,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
    resolve: { dedupe: ["react", "react-dom", "@mui/material"] },
  };
  await vite.build(config);
  serving = await vite.preview(config);
  const address = serving.httpServer.address();
  if (
    !address ||
    typeof address === "string" ||
    address.address !== "127.0.0.1"
  )
    throw new Error("Preview did not bind to loopback");
  process.send?.({ port: address.port });
} catch (error) {
  process.send?.(
    { error: describeFailure(error, "build or serve Vite preview", temporary) },
    () => {
      void stop();
    },
  );
  if (!process.send) await stop();
}
