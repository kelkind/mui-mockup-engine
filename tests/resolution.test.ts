import { describe, expect, test } from "vitest";
import { CommandError } from "../engine/npm.ts";
import {
  core,
  resolveDependencies,
  selectDependencies,
  selectMuiVersion,
} from "../engine/resolution.ts";
import { fakeNpm, metadata } from "./fixtures.ts";

const versions = [
  "5.9.0",
  "5.10.0",
  "5.10.1-rc.1",
  "7.0.0",
  "7.1.0",
  "8.0.0-alpha.1",
];

describe("MUI selectors", () => {
  test("major uses semantic order and excludes prereleases", () => {
    expect(selectMuiVersion("5", versions)).toBe("5.10.0");
  });

  test("exact and latest preserve the requested version or tag", () => {
    expect(selectMuiVersion("5.9.0", versions)).toBe("5.9.0");
    expect(selectMuiVersion("latest", versions, "7.0.0")).toBe("7.0.0");
    expect(() =>
      selectMuiVersion("latest", versions, "8.0.0-alpha.1"),
    ).toThrowError(expect.objectContaining({ code: "VERSION_UNAVAILABLE" }));
  });

  test.each(["v7", "^7", "7.0", "07", "7.0.0-rc.1", "../../7", "7.0.0 "])(
    "rejects %s",
    (selector) => {
      expect(() => selectMuiVersion(selector, versions)).toThrowError(
        expect.objectContaining({ code: "INVALID_SELECTOR" }),
      );
    },
  );

  test.each(["6", "7.3.0"])("rejects unavailable %s", (selector) => {
    expect(() => selectMuiVersion(selector, versions)).toThrowError(
      expect.objectContaining({ code: "VERSION_UNAVAILABLE" }),
    );
  });
});

test("selects the highest compatible pins with matching React runtime and type majors", async () => {
  const { dependencies } = await resolveDependencies("latest", fakeNpm());
  expect(dependencies).toMatchObject({
    [core]: "7.3.0",
    "@mui/icons-material": "7.4.0",
    react: "19.1.0",
    "react-dom": "19.1.0",
    "@types/react": "19.1.2",
    "@types/react-dom": "19.1.0",
  });
  expect((await resolveDependencies("5", fakeNpm())).dependencies.react).toBe(
    "18.3.0",
  );
});

test("rejects a peer conflict with a package and range diagnostic", () => {
  const incompatible = {
    ...metadata,
    "@mui/icons-material": [metadata["@mui/icons-material"][2]],
  };
  expect(() =>
    selectDependencies("7.3.0", incompatible, {
      node: "26.5.0",
      npm: "11.17.0",
    }),
  ).toThrowError(
    expect.objectContaining({
      code: "DEPENDENCY_CONFLICT",
      detail: expect.stringContaining("@mui/material ^8.0.0"),
    }),
  );
});

test("rejects a selected Core version that requires a newer Node", () => {
  const incompatible = {
    ...metadata,
    [core]: [{ version: "7.3.0", engines: { node: ">=30" } }],
  };
  expect(() =>
    selectDependencies("7.3.0", incompatible, {
      node: "26.5.0",
      npm: "11.17.0",
    }),
  ).toThrowError(
    expect.objectContaining({
      code: "DEPENDENCY_CONFLICT",
      detail: expect.stringContaining("node >=30"),
    }),
  );
});

test("preserves registry subprocess errors", async () => {
  const error = new CommandError(
    "REGISTRY_ERROR",
    "npm view failed",
    "ENOTFOUND",
  );
  await expect(
    resolveDependencies("latest", async () => {
      throw error;
    }),
  ).rejects.toBe(error);
});

test("rejects malformed registry JSON", async () => {
  await expect(
    resolveDependencies("5", async () => "invalid json"),
  ).rejects.toMatchObject({
    code: "REGISTRY_ERROR",
  });
});
