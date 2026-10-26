import { describe, expect, it } from "vitest";
import { call } from "./helpers";

describe("public site", () => {
  it("renders the home page with the site title", async () => {
    const res = await call("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>emlog</title>");
  });

  it("answers health checks", async () => {
    expect(await (await call("/api/health")).json()).toEqual({ ok: true });
  });
});
