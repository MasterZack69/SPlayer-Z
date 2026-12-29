import { describe, expect, it, vi } from "vitest";
import { ErrorCode } from "@shared/types/errors";
vi.mock("@/composables/useToast", () => ({ toast: {} }));
vi.mock("@/composables/useDialog", () => ({ dialog: {} }));
vi.mock("@/i18n", () => ({ default: {} }));
import { isSkippableError } from "./errors";

describe("播放失败跳曲范围", () => {
  it("keeps network failures on the current track and skips unusable files or sources", () => {
    expect(isSkippableError(ErrorCode.NETWORK_ERROR)).toBe(false);
    expect(isSkippableError(ErrorCode.NETWORK_TIMEOUT)).toBe(false);
    expect(isSkippableError(ErrorCode.FILE_DECODE_ERROR)).toBe(true);
    expect(isSkippableError(ErrorCode.URL_RESOLVE_FAILED)).toBe(true);
  });
});
