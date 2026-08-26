import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "./App";

describe("App", () => {
  it("states the revision-safety product promise", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", {
        name: "Revision-safe shift planning for people and agents.",
      }),
    ).toBeVisible();
  });
});
