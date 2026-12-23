import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./AnthonScenarioDemo", () => ({
  AnthonScenarioDemo: () => <div data-testid="scenario-demo" />,
}));

import { PageWrapper } from "@/components/ui/page-wrapper";
import { Hero } from "./Hero";

describe("Hero", () => {
  it("is visible in the static HTML, before any script runs", () => {
    const html = renderToStaticMarkup(
      <PageWrapper>
        <Hero />
      </PageWrapper>,
    );

    expect(html).toContain("La testa giusta,");
    expect(html).toContain("Racconta ad Anthon");
    expect(html).not.toMatch(/opacity:\s*0|data-reveal="hidden"/);
  });
});
