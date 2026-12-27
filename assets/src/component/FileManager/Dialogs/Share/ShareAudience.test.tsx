import { createInstance } from "i18next";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import application from "../../../../../public/locales/en-US/application.json";
import {
  AccessRules,
  canSetPermission,
  permissionsForMask,
  restrictToRecipients,
  rolePresets,
  shareAudience,
  togglePermission,
} from "../../../../util/shareAccess";
import ShareAudience from "./ShareAudience";

describe("share audience", () => {
  const scenarios: [AccessRules | undefined, string][] = [
    [undefined, "allowBoth"],
    [{}, "allowBoth"],
    [{ guest: 15, everyone: 1, denied: 0 }, "allowBoth"],
    [{ guest: 1 }, "allowGuests"],
    [{ everyone: 1, guest: 0 }, "allowMembers"],
    [{ everyone: 0, "group:staff": 5, denied: 0 }, "allowSelected"],
    [{ selected: 1 }, "allowSelected"],
    [{ guest: 0, everyone: 0, denied: 0 }, "ownerOnly"],
  ];
  it.each(scenarios)("summarizes the effective general rules for %o", (rules, expected) => {
    expect(shareAudience(rules)).toBe(expected);
  });

  it("can close legacy public links without causing an empty public rule set", () => {
    expect(restrictToRecipients()).toEqual({ guest: 0, everyone: 0 });
    expect(restrictToRecipients({})).toEqual({ guest: 0, everyone: 0 });
    const full = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ["user" + i, 1]));
    expect(restrictToRecipients(full)).toEqual(full);
  });

  it("renders a one-click restriction without editing recipient permissions or removing a denial", async () => {
    const rules = Object.freeze({ guest: 3, everyone: 15, "group:staff": 5, alex: 0, max: 1 });
    const change = vi.fn();
    const i18n = createInstance();
    await i18n.init({ lng: "en", defaultNS: "application", resources: { en: { application } } });
    const host = document.createElement("div");
    const root = createRoot(host);
    const render = (value: AccessRules) =>
      act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <ShareAudience value={value} onChange={change} />
          </I18nextProvider>,
        );
      });
    try {
      await render(rules);
      expect(host.textContent).toContain(application.workspace.allowBoth);
      expect(change).not.toHaveBeenCalled();
      await act(async () => host.querySelector("button")!.click());
      const expected = { guest: 0, everyone: 0, "group:staff": 5, alex: 0, max: 1 };
      expect(change).toHaveBeenCalledExactlyOnceWith(expected);
      await render(expected);
      expect(host.textContent).toContain(application.workspace.allowSelected);
      expect(host.querySelector("button")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("preserves old editor masks unless a user explicitly grants comments", () => {
    expect(permissionsForMask(0)).toEqual([]);
    expect(permissionsForMask(5)).toEqual(["view", "modify"]);
    expect(permissionsForMask(15)).toEqual(["view", "create", "modify", "remove"]);
    expect(permissionsForMask(17)).toEqual(["view", "comment"]);
    expect(permissionsForMask(31)).toEqual(["view", "create", "modify", "remove", "comment"]);
    expect(togglePermission(15, 2)).toBe(11);
    expect(togglePermission(31, 4)).toBe(15);
    expect(togglePermission(0, 4)).toBe(17);
    expect(togglePermission(17, 0)).toBe(0);
  });

  it("offers a non-editing reviewer and only applicable edit rights for each resource", () => {
    expect(rolePresets(false, false, false).map((p) => p.mask)).toEqual([1, 17, 31]);
    expect(rolePresets(true, false, false).map((p) => p.mask)).toEqual([1, 17, 21]);
    expect(canSetPermission("create", true, false, false)).toBe(false);
    expect(canSetPermission("remove", true, false, false)).toBe(false);
    expect(canSetPermission("comment", true, false, true)).toBe(true);
  });

  it("never gives guests a comment permission through presets or manual controls", () => {
    expect(rolePresets(false, true, false).map((p) => p.mask)).toEqual([1, 15]);
    expect(rolePresets(true, true, false).map((p) => p.mask)).toEqual([1, 5]);
    expect(rolePresets(true, true, true).map((p) => p.mask)).toEqual([1]);
    expect(canSetPermission("comment", false, true, false)).toBe(false);
    expect(canSetPermission("modify", false, true, true)).toBe(false);
  });
});
