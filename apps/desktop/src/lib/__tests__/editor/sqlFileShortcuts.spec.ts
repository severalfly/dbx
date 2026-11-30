import { describe, expect, it } from "vitest";
import { isOpenSqlFilesShortcut, isGlobalFileSearchShortcut } from "@/lib/editor/keyboardShortcuts";
import { DEFAULT_SHORTCUT_SETTINGS } from "@/lib/editor/shortcutRegistry";

const keyEvent = (key: string, extra: Record<string, boolean> = {}) => ({
  key,
  code: "Key" + key.toUpperCase(),
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...extra,
});

describe("SQL file quick shortcuts", () => {
  it("defaults Ctrl+O to the SQL file picker", () => {
    expect(DEFAULT_SHORTCUT_SETTINGS.openSqlFiles).toBe("Mod+O");
    expect(isOpenSqlFilesShortcut(keyEvent("o", { ctrlKey: true }), DEFAULT_SHORTCUT_SETTINGS)).toBe(true);
    expect(isOpenSqlFilesShortcut(keyEvent("o"), DEFAULT_SHORTCUT_SETTINGS)).toBe(false);
    expect(isOpenSqlFilesShortcut(keyEvent("o", { ctrlKey: true, shiftKey: true }), DEFAULT_SHORTCUT_SETTINGS)).toBe(false);
  });

  it("defaults Ctrl+Shift+F to SQL file content search", () => {
    expect(DEFAULT_SHORTCUT_SETTINGS.globalFileSearch).toBe("Mod+Shift+F");
    expect(isGlobalFileSearchShortcut(keyEvent("f", { ctrlKey: true, shiftKey: true }), DEFAULT_SHORTCUT_SETTINGS)).toBe(true);
    expect(isGlobalFileSearchShortcut(keyEvent("f", { ctrlKey: true }), DEFAULT_SHORTCUT_SETTINGS)).toBe(false);
  });

  it("keeps the legacy quick-open and global-search bindings", () => {
    expect(DEFAULT_SHORTCUT_SETTINGS.quickOpen).toBe("Mod+P");
    expect(DEFAULT_SHORTCUT_SETTINGS.globalSearch).toBe("Mod+Alt+F");
  });
});
