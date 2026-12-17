/*
 * The Google sign-in window and the steps after it (meeting of 17 Dec 2026).
 * Closing the window left "Continue with Google" disabled: Firebase reports
 * the close about eight seconds later. And a Google sign-in that went
 * through opened the invite-code step with its button already "Checking…",
 * until a reload. The panel runs through stub-uia11y-hooks.ts with the
 * stub-auditfix-auth.ts sign-in.
 */
import assert from "node:assert/strict";
import test from "node:test";
import React, { type ReactNode } from "react";
import { stubModule } from "./support/route-harness";
import { FakeEvent, installDom, settle, type FakeWindow } from "./support/stub-uia11y-dom";
import { elements, mount, textOf } from "./support/stub-uia11y-hooks";

stubModule("/src/components/auth/AuthProvider.tsx", new URL("./support/stub-auditfix-auth.ts", import.meta.url).href);
stubModule("/src/components/theme/ThemeProvider.tsx", new URL("./support/stub-auditfix-theme.ts", import.meta.url).href);
(globalThis as { React?: typeof React }).React = React;

const closed = () => Object.assign(new Error("Firebase: Error (auth/popup-closed-by-user)."), { code: "auth/popup-closed-by-user" });

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function panelWith(auth: Record<string, unknown>) {
  const dom = installDom("https://papertrend.test/login");
  Object.assign(dom.window, { navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0" } });
  globalThis.__auditfixAuth = auth;
  const { default: AuthPanel } = await import("../src/components/auth/AuthPanel");
  const panel = mount(AuthPanel, {});
  const button = (label: RegExp) =>
    elements(panel.tree).find((found) => found.type === "button" && label.test(textOf(found.props.children as ReactNode)))!;
  const google = () => button(/Continue with Google/);
  const returnToPage = () => {
    for (const entry of (dom.window as unknown as FakeWindow).listening("focus")) entry.listener(new FakeEvent("focus"));
  };
  return { dom, panel, button, google, returnToPage, window: dom.window as unknown as FakeWindow };
}

test("closing the Google window gives the button back without waiting for Firebase", async () => {
  const signIn = deferred();
  const page = await panelWith({ signInWithProvider: () => signIn.promise });
  try {
    (page.google().props.onClick as () => void)();
    await settle();
    assert.equal(page.google().props.disabled, true, "busy while the window is open");

    page.returnToPage();
    page.window.advance(1499);
    await settle();
    assert.equal(page.google().props.disabled, true, "a moment's grace for a sign-in that is finishing");
    page.window.advance(1500);
    await settle();
    assert.equal(page.google().props.disabled, false, "back on the page: the button is ready again");

    // Firebase's own report arrives later; the reader already has the button.
    signIn.reject(closed());
    await settle();
    assert.doesNotMatch(textOf(page.panel.tree), /window closed/);
    assert.equal(page.google().props.disabled, false);
    assert.equal(page.window.listening("focus").length, 0, "the listener goes with the attempt");
    page.panel.unmount();
  } finally {
    page.dom.restore();
  }
});

test("a window closed without coming back still ends in plain words", async () => {
  const signIn = deferred();
  const page = await panelWith({ signInWithProvider: () => signIn.promise });
  try {
    (page.google().props.onClick as () => void)();
    signIn.reject(closed());
    await settle();
    assert.match(textOf(page.panel.tree), /The sign-in window closed before it finished\. Try again\./);
    assert.equal(page.google().props.disabled, false);
    page.panel.unmount();
  } finally {
    page.dom.restore();
  }
});

test("a second click replaces the first window, and the first one's late report is dropped", async () => {
  const first = deferred();
  const second = deferred();
  const attempts = [first, second];
  const page = await panelWith({ signInWithProvider: () => attempts.shift()!.promise });
  try {
    (page.google().props.onClick as () => void)();
    page.returnToPage();
    page.window.advance(1500);
    await settle();
    (page.google().props.onClick as () => void)();
    await settle();
    first.reject(Object.assign(new Error("Firebase: Error (auth/cancelled-popup-request)."), { code: "auth/cancelled-popup-request" }));
    await settle();
    assert.equal(page.google().props.disabled, true, "the second window is still open");
    assert.doesNotMatch(textOf(page.panel.tree), /window closed/);
    second.resolve();
    await settle();
    assert.equal(page.google().props.disabled, false);
    page.panel.unmount();
  } finally {
    page.dom.restore();
  }
});

test("after Google, the invite-code step opens ready to submit", async () => {
  const page = await panelWith({ signInWithProvider: async () => undefined });
  try {
    (page.google().props.onClick as () => void)();
    // The profile check finds no account yet and asks for a code.
    globalThis.__auditfixAuth = {
      ...globalThis.__auditfixAuth,
      authErrorCode: "invite_required",
      authError: "Papertrend is invite-only. Enter the code you were given.",
    };
    page.panel.rerender({});
    await settle();
    const join = page.button(/Join Papertrend|Checking/);
    assert.equal(textOf(join.props.children as ReactNode).trim(), "Join Papertrend");
    assert.equal(join.props.disabled, false);
    page.panel.unmount();
  } finally {
    page.dom.restore();
  }
});

test("the invite-code step opens ready even while a Google sign-in is still settling", async () => {
  const signIn = deferred();
  const page = await panelWith({ signInWithProvider: () => signIn.promise });
  try {
    (page.google().props.onClick as () => void)();
    await settle();
    globalThis.__auditfixAuth = { ...globalThis.__auditfixAuth, authErrorCode: "invite_required", authError: "Enter your code." };
    page.panel.rerender({});
    await settle();
    assert.equal(page.button(/Join Papertrend|Checking/).props.disabled, false);
    signIn.resolve();
    await settle();
    page.panel.unmount();
  } finally {
    page.dom.restore();
  }
});
