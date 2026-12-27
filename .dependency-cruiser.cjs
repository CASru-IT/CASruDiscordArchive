const { readdirSync } = require("node:fs");
function names(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}
const apps = names("apps");
const packages = names("packages");
module.exports = {
  forbidden: [
    { name: "no-cycles", severity: "error", from: {}, to: { circular: true } },
    { name: "no-unresolved", severity: "error", from: {}, to: { couldNotResolve: true } },
    ...apps.map((app) => ({
      name: `isolate-${app}`,
      severity: "error",
      from: { pathNot: `^apps/${app}/` },
      to: { path: `^apps/${app}/` },
    })),
    ...packages.flatMap((pkg) => {
      const prefix = `^packages/${pkg}/src/`;
      return [
        {
          name: `public-${pkg}`,
          severity: "error",
          from: { pathNot: prefix },
          to: {
            path: `${prefix}(?!index\\.ts$|adapters/(?:postgres|volume|opensearch|zip)/index\\.ts$${pkg === "search" ? "|adapters/generation/index\\.ts$|validation/index\\.ts$" : ""})`,
          },
        },
        {
          name: `domain-${pkg}`,
          severity: "error",
          from: { path: `${prefix}domain/`, pathNot: "\\.test\\.ts$" },
          to: { pathNot: `${prefix}domain/` },
        },
        {
          name: `ports-${pkg}`,
          severity: "error",
          from: {
            path: `${prefix}(application/|index\\.ts$)`,
            pathNot: "^packages/db/src/index\\.ts$",
          },
          to: { path: "/adapters/|(^|/)(drizzle-orm|postgres|fastify|discord\\.js)(/|$)" },
        },
        {
          name: `assembly-${pkg}`,
          severity: "error",
          from: { pathNot: `(^apps/[^/]+/src/main\\.ts$|${prefix}adapters/)` },
          to: {
            path: `${prefix}adapters/(?:postgres|volume|opensearch|zip|generation)/index\\.ts$`,
          },
        },
      ];
    }),
  ],
  options: {
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|coverage)/" },
    tsConfig: { fileName: "tools/tsconfig.arch.json" },
    tsPreCompilationDeps: true,
  },
};
