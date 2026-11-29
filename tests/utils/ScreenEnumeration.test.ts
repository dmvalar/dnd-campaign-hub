import { describe, expect, it, vi } from "vitest";
import { enumerateScreens } from "../../src/utils/ScreenEnumeration";

describe("screen enumeration from popout windows", () => {
  it("uses the initiating window for permission and multi-monitor enumeration", async () => {
    const getScreenDetails = vi.fn(async () => ({ screens: [
      { label: "Table", left: 0, top: 0, width: 1920, height: 1080 },
      { label: "Wall", left: 1920, top: 0, width: 2560, height: 1440 },
    ] }));
    const sourceWindow = { getScreenDetails, devicePixelRatio: 2 } as unknown as Window;
    const screens = await enumerateScreens(sourceWindow);
    expect(getScreenDetails).toHaveBeenCalledOnce();
    expect(screens.map(screen => screen.label)).toEqual(["Table", "Wall"]);
    expect(screens[1]).toMatchObject({ left: 1920, width: 2560, devicePixelRatio: 2 });
  });

  it("uses the initiating window's screen if multi-monitor access is unavailable", async () => {
    const sourceWindow = { devicePixelRatio: 1.5, screen: {
      width: 1280, height: 720, availWidth: 1280, availHeight: 680, availLeft: 1920, availTop: 0,
    }, getScreenDetails: vi.fn(async () => { throw new Error("Permission denied"); }) } as unknown as Window;
    expect(await enumerateScreens(sourceWindow)).toMatchObject([{ left: 1920, width: 1280, availHeight: 680, devicePixelRatio: 1.5 }]);
  });
});
