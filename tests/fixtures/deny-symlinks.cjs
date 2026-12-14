const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");

function denied(target, path) {
  return Object.assign(new Error(`EPERM: symlink '${target}' -> '${path}'`), {
    code: "EPERM",
    syscall: "symlink",
    path: target,
    dest: path,
  });
}

fs.symlinkSync = (target, path) => {
  throw denied(target, path);
};
fs.symlink = (target, path, type, callback = type) => {
  queueMicrotask(() => callback(denied(target, path)));
};
fs.promises.symlink = async (target, path) => {
  throw denied(target, path);
};
syncBuiltinESMExports();

globalThis[Symbol.for("mui.mockup.symlink-denial")] = true;
