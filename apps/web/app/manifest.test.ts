import { describe, expect, it } from "vitest";
import manifest from "./manifest";

describe("CarePilot PWA manifest", () => {
  it("identifies the installed app and uses accessible standalone behavior", () => {
    expect(manifest()).toEqual(expect.objectContaining({
      name: "CarePilot",
      short_name: "CarePilot",
      start_url: "/",
      display: "standalone",
      theme_color: "#174e7a"
    }));
  });
});
