import path from "node:path";
const root = path.resolve(import.meta.dirname, "../..");
const setupFiles = [path.join(root, "qa/_diag/shots.ts"), ...(process.env.QA_FONT ? [path.join(root, "qa/fonts/font-setup.ts")] : [])];
export default { root, test: { environment: "node", include: ["qa/**/*.mounted.test.ts"], setupFiles }, resolve: { alias: { "@": root, "server-only": path.join(root, "lib/test/server-only-stub.ts") } } };
