import { it, expect } from "vitest";
import { slideContent } from "./slideSource";
it("persists HTML edits verbatim and regenerates HTML from the next visual revision", () => {
  const slides = [{ id: "a", title: "New & final", notes: "speaker", bullets: ["first"] }];
  expect(slideContent(slides, "<section>old</section>")).toBe("<section>old</section>");
  expect(slideContent(slides)).toContain("<h1>New &amp; final</h1>");
});
