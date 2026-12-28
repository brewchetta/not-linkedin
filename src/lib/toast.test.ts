// Tests for src/lib/toast.ts: the rules behind the pop-up toasts. Run with `npm test`.
// Every expectation is written out by hand (not computed with the code under test), and the policy numbers (8 s,
// three toasts, an 8 px gap) are pinned as literals so a change to them is a deliberate, visible edit here too.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_TOASTS,
  NOTICE_AUTO_DISMISS_MS,
  TOAST_GAP_PX,
  addToast,
  autoDismissMs,
  hasAnyParam,
  lookupCode,
  removeToast,
  toastLabel,
  toastRole,
  toastTop,
  withoutParams,
  type Toast,
} from "./toast.ts";

describe("policy numbers", () => {
  it("notices close after 8 seconds, at most 3 toasts show, 8px under the nav", () => {
    assert.equal(NOTICE_AUTO_DISMISS_MS, 8000);
    assert.equal(MAX_TOASTS, 3);
    assert.equal(TOAST_GAP_PX, 8);
  });
});

describe("toastRole / autoDismissMs / toastLabel", () => {
  it("an error is an assertive alert that never closes by itself (WCAG 2.2.1)", () => {
    assert.equal(toastRole("error"), "alert");
    assert.equal(autoDismissMs("error"), null);
    assert.equal(toastLabel("error"), "Problem");
  });
  it("a notice is a polite status that closes after 8000 ms", () => {
    assert.equal(toastRole("notice"), "status");
    assert.equal(autoDismissMs("notice"), 8000);
    assert.equal(toastLabel("notice"), "Done");
  });
});

describe("lookupCode", () => {
  const table = { saved: "Saved.", rate_limited: "Too many tries." } as const;
  it("returns the sentence for a known code", () => {
    assert.equal(lookupCode(table, "saved"), "Saved.");
    assert.equal(lookupCode(table, "rate_limited"), "Too many tries.");
  });
  it("never echoes a crafted sentence from the URL", () => {
    assert.equal(lookupCode(table, "Your account is locked. Call 555-0100."), null);
    assert.equal(lookupCode(table, "Saved."), null, "the TEXT of an entry is not a code");
  });
  it("refuses prototype keys, arrays, empty strings and missing values", () => {
    assert.equal(lookupCode(table, "constructor"), null);
    assert.equal(lookupCode(table, "__proto__"), null);
    assert.equal(lookupCode(table, "toString"), null);
    assert.equal(lookupCode(table, ["saved"]), null);
    assert.equal(lookupCode(table, ""), null);
    assert.equal(lookupCode(table, undefined), null);
  });
});

describe("hasAnyParam", () => {
  it("is true when one of the keys is present, with or without a leading ?", () => {
    assert.equal(hasAnyParam("?error=x", ["error"]), true);
    assert.equal(hasAnyParam("q=a&notice=saved", ["error", "notice"]), true);
    assert.equal(hasAnyParam("?saved=", ["saved"]), true, "an empty value still counts as present");
  });
  it("is false when none is present", () => {
    assert.equal(hasAnyParam("?q=error", ["error"]), false, "a VALUE equal to the key does not count");
    assert.equal(hasAnyParam("", ["error"]), false);
    assert.equal(hasAnyParam("?error=x", []), false);
  });
});

describe("withoutParams", () => {
  it("removes only the given keys and keeps the rest in order", () => {
    assert.equal(withoutParams("?q=pipes&error=rate_limited&page=2", ["error"]), "?q=pipes&page=2");
    assert.equal(withoutParams("?notice=saved&month=2026-12", ["error", "notice"]), "?month=2026-12");
  });
  it("returns an empty string when nothing is left", () => {
    assert.equal(withoutParams("?error=failed", ["error"]), "");
    assert.equal(withoutParams("", ["error"]), "");
  });
  it("removes every copy of a repeated key", () => {
    assert.equal(withoutParams("?error=a&error=b&q=x", ["error"]), "?q=x");
  });
  it("leaves the string alone when the key is absent", () => {
    assert.equal(withoutParams("?q=x", ["error"]), "?q=x");
  });
});

describe("addToast", () => {
  const n = (id: number, text = `n${id}`): Toast => ({ id, kind: "notice", text });
  const e = (id: number, text = `e${id}`): Toast => ({ id, kind: "error", text });

  it("appends to the end and never changes the old array", () => {
    const before = [n(1)];
    const after = addToast(before, e(2));
    assert.deepEqual(after, [n(1), e(2)]);
    assert.deepEqual(before, [n(1)]);
    assert.notEqual(after, before);
  });
  it("ignores a second copy of the same kind and text", () => {
    assert.deepEqual(addToast([n(1, "Saved.")], n(2, "Saved.")), [n(1, "Saved.")]);
  });
  it("adds the same text when the kind differs", () => {
    assert.deepEqual(addToast([n(1, "X")], e(2, "X")), [n(1, "X"), e(2, "X")]);
  });
  it("keeps exactly the maximum without dropping anything", () => {
    assert.deepEqual(addToast([n(1), n(2)], n(3)), [n(1), n(2), n(3)]);
  });
  it("over the maximum, drops the oldest NOTICE even when an older error exists", () => {
    assert.deepEqual(addToast([e(1), n(2), n(3)], n(4)), [e(1), n(3), n(4)]);
  });
  it("drops the oldest error only when every toast is an error", () => {
    assert.deepEqual(addToast([e(1), e(2), e(3)], e(4)), [e(2), e(3), e(4)]);
  });
  it("can drop the toast just added when it is the only notice", () => {
    assert.deepEqual(addToast([e(1), e(2)], n(3), 2), [e(1), e(2)]);
  });
});

describe("removeToast", () => {
  it("removes the matching id and keeps the others", () => {
    const stack: Toast[] = [
      { id: 1, kind: "notice", text: "a" },
      { id: 2, kind: "error", text: "b" },
    ];
    assert.deepEqual(removeToast(stack, 1), [{ id: 2, kind: "error", text: "b" }]);
    assert.deepEqual(removeToast(stack, 9), stack);
  });
});

describe("toastTop", () => {
  it("sits 8px under the header when the header is lower than the menu button", () => {
    assert.equal(toastTop(120, 54), 128);
  });
  it("sits 8px under the menu button once the header has scrolled away", () => {
    assert.equal(toastTop(-300, 54), 62);
  });
  it("uses the header alone when there is no menu button (desktop)", () => {
    assert.equal(toastTop(96, null), 104);
  });
  it("never goes above the top of the window", () => {
    assert.equal(toastTop(-40, null), 8);
    assert.equal(toastTop(null, null), 8);
  });
  it("takes a custom gap", () => {
    assert.equal(toastTop(10, 20, 0), 20);
  });
});
