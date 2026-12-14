const { spawnSync } = require("node:child_process");
const { dirname, join } = require("node:path");

const preload = join(__dirname, "deny-symlinks.cjs").replaceAll("\\", "/");
const vitest = join(
  dirname(require.resolve("vitest/package.json")),
  "vitest.mjs",
);
const result = spawnSync(
  process.execPath,
  [vitest, "run", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require="${preload}"`]
        .filter(Boolean)
        .join(" "),
      MUI_VERIFY_SYMLINK_DENIAL: "1",
      npm_config_offline: "true",
    },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
