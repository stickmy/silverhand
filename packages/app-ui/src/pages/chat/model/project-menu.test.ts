import { describe, expect, it, vi } from "vitest";
import { projectMenuSections } from "./project-menu";

describe("projectMenuSections", () => {
  it("orders primary project actions as Create channel, Mute, Sort, Settings, with Leave trailing", () => {
    const onCreateChannel = vi.fn();
    const onMute = vi.fn();
    const onSort = vi.fn();
    const onOpenSettings = vi.fn();
    const onLeave = vi.fn();

    const sections = projectMenuSections({
      onCreateChannel,
      mute: { label: "Mute", next: true, run: onMute },
      sort: { mode: "recent", onChange: onSort },
      onOpenSettings,
      onLeave,
    });

    expect(sections[0]!.map((entry) => entry.id)).toEqual([
      "create-channel",
      "mute",
      "sort",
      "settings",
    ]);
    expect(sections[0]![3]!.label).toBe("Settings");
    expect(sections[1]!.map((entry) => entry.id)).toEqual(["leave"]);
    expect(sections[1]![0]!.destructive).toBe(true);
  });

  it("omits unavailable capabilities cleanly (agent space / recent focus)", () => {
    const sections = projectMenuSections({
      onCreateChannel: vi.fn(),
      sort: { mode: "manual", onChange: vi.fn() },
    });

    expect(sections[0]!.map((entry) => entry.id)).toEqual(["create-channel", "sort"]);
    expect(sections[1]).toEqual([]);
  });

  it("checks the active sort mode and dispatches mode changes", () => {
    const onChange = vi.fn();
    const sections = projectMenuSections({
      sort: { mode: "manual", onChange },
    });

    const sortEntry = sections[0]![0]!;
    const sortChoices = sortEntry.submenu?.[0] ?? [];
    expect(sortChoices.map((entry) => [entry.id, entry.checked])).toEqual([
      ["sort.recent", false],
      ["sort.manual", true],
    ]);

    sortChoices[0]!.run?.();
    expect(onChange).toHaveBeenCalledWith("recent");
  });
});
