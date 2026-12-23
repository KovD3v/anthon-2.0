import { existsSync, globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROUTE_GROUPS_WITH_MOTION = ["(chat)", "(admin)", "(onboarding)"];

// Without LazyMotion above them, `m.*` elements keep their `initial` style,
// often opacity 0, so content disappears and nothing reports an error.
describe("framer-motion usage", () => {
  it("stays inside the route groups that render MotionProvider", () => {
    for (const group of ROUTE_GROUPS_WITH_MOTION) {
      const layout = `src/app/${group}/layout.tsx`;
      expect(existsSync(layout), layout).toBe(true);
      expect(readFileSync(layout, "utf8")).toContain("<MotionProvider>");
    }

    const outside = globSync("src/{app,components}/**/*.tsx").filter(
      (file) =>
        !file.endsWith(".test.tsx") &&
        !ROUTE_GROUPS_WITH_MOTION.some((group) =>
          file.startsWith(`src/app/${group}/`),
        ) &&
        /from "(framer-motion|@\/components\/ui\/animated-grid)"/.test(
          readFileSync(file, "utf8"),
        ),
    );

    expect(outside.sort()).toEqual([
      "src/components/providers/motion-provider.tsx",
      "src/components/ui/animated-grid.tsx",
    ]);
  });
});
