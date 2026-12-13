import path from "node:path";
const root = path.resolve(import.meta.dirname, "../..");
export default { root, test: { environment: "node", include: ["qa/**/*.mounted.test.ts"], setupFiles: [path.join(root, "qa/_diag/setup.ts")] }, resolve: { alias: { "@": root, "server-only": path.join(root, "lib/test/server-only-stub.ts") } } };
