"use client";

/*
 * Settings, in two groups a reader can tell apart at a glance:
 *
 *  - Account: things about you that follow you into every repository - your
 *    profile, how you sign in, and how the app looks.
 *  - Repository: things about the repository that is open - its name and
 *    description, and how its papers are classified.
 *
 * Every control here writes to something real. The earlier page also carried
 * a goal, an intake source and output defaults that nothing read, a "Reset
 * repository" that only cleared this browser, and a placeholder workspace name;
 * those are gone rather than restyled.
 */

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type JSX, type ReactNode } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useTheme, type ThemePreference } from "@/components/theme/ThemeProvider";
import AnalysisProfileEditor from "@/components/workspace/AnalysisProfileEditor";
import { useWorkspaceProfile } from "@/components/workspace/WorkspaceProvider";
import {
  ArrowRightIcon,
  BookOpenIcon,
  CheckCircleIcon,
  CheckIcon,
  CopyIcon,
  EmailIcon,
  EqualizerIcon,
  EyeIcon,
  EyeSlashIcon,
  FolderIcon,
  KeyIcon,
  LogoutIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  ShieldCheckIcon,
  SunIcon,
  TrashIcon,
  UploadIcon,
  UserCircleIcon,
} from "@/components/ui/Icons";
import {
  buttonClass,
  chipClass,
  fieldClass,
  hintClass,
  labelClass,
  menuItemClass,
  panelClass,
  selectedClass,
  type ChipTone,
} from "@/components/ui/controls";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import SharedRepositoryNote from "@/components/workspace/SharedRepositoryNote";
import TypeToConfirmDialog from "@/components/ui/TypeToConfirmDialog";
import { friendlyAuthError, MIN_NEW_PASSWORD_LENGTH } from "@/lib/auth/auth-errors";
import { AVATAR_DATA_URL_MAX, AVATAR_SIZE, AVATAR_SOURCE_MAX_BYTES, isDisplayableAvatar } from "@/lib/avatar";
import { ACCESS_REQUEST_INVITE_DAYS, ACCESS_REQUEST_RETENTION_DAYS } from "@/lib/access-request-limits";
import { createGeneralAnalysisProfile, sanitizeProjectAnalysisProfile } from "@/lib/project-analysis-profile";
import type { ProjectAnalysisProfile } from "@/types/workspace";

type SectionId = "profile" | "security" | "appearance" | "repository" | "analysis" | "invites" | "requests";

type SectionDef = {
  id: SectionId;
  group: "Account" | "Repository" | "Admin";
  label: string;
  description: string;
  icon: (props: { className?: string }) => JSX.Element;
};

const PROJECT_ANALYSIS_PROFILES_ENABLED =
  process.env.NEXT_PUBLIC_PROJECT_ANALYSIS_PROFILES_ENABLED === "true";

const SECTIONS: SectionDef[] = [
  {
    id: "profile",
    group: "Account",
    label: "Profile",
    description: "Your name and picture, as the workspace shows them.",
    icon: UserCircleIcon,
  },
  {
    id: "security",
    group: "Account",
    label: "Sign-in & security",
    description: "How you sign in, your password, and this device's session.",
    icon: ShieldCheckIcon,
  },
  {
    id: "appearance",
    group: "Account",
    label: "Appearance",
    description: "Light, dark, or matching your device.",
    icon: PaletteIcon,
  },
  {
    id: "repository",
    group: "Repository",
    label: "General",
    description: "The repository's name, description and ID.",
    icon: FolderIcon,
  },
  {
    id: "analysis",
    group: "Repository",
    label: "Analysis & classification",
    description: "How the papers in this repository are sorted into research areas.",
    icon: EqualizerIcon,
  },
  {
    id: "invites",
    group: "Admin",
    label: "Invite codes",
    description: "Who may create an account while Papertrend is invite-only.",
    icon: KeyIcon,
  },
  {
    id: "requests",
    group: "Admin",
    label: "Access requests",
    description: "People without an account asking for an invite code.",
    icon: EmailIcon,
  },
];

const VISIBLE_SECTIONS = PROJECT_ANALYSIS_PROFILES_ENABLED
  ? SECTIONS
  : SECTIONS.filter((section) => section.id !== "analysis");

/** Old ?section= values still land on the page that took their place. */
const LEGACY_SECTIONS: Record<string, SectionId> = {
  general: "repository",
  project: "repository",
  access: "security",
  account: "profile",
};

function resolveSection(requested: string | null): SectionId {
  if (!requested) return "profile";
  const mapped = LEGACY_SECTIONS[requested] ?? requested;
  return VISIBLE_SECTIONS.some((section) => section.id === mapped) ? (mapped as SectionId) : "profile";
}

const SIGN_IN_METHOD_LABELS: Record<string, string> = {
  password: "Email and password",
  email: "Email and password",
  "google.com": "Google",
  google: "Google",
  "facebook.com": "Facebook",
  facebook: "Facebook",
};

function formatDate(value?: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

function initialsOf(name: string, email: string) {
  const source = name.trim() || email.split("@")[0] || "";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : source.slice(0, 2);
  return letters.toUpperCase() || "?";
}

/* ------------------------------------------------------------ layout parts */

function Section({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className={`${panelClass} overflow-hidden`}>
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        {description ? <p className="mt-1 text-sm leading-6 text-body">{description}</p> : null}
      </div>
      <div className="px-5 pb-5 sm:px-6 sm:pb-6">{children}</div>
      {footer ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-canvas/60 px-5 py-3 sm:px-6">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

/** One setting: its name and help on the left, the control on the right. */
function Row({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-3 border-t border-hairline py-5 first:border-t-0 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)] md:gap-8">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className={labelClass}>
            {label}
          </label>
        ) : (
          <p className={labelClass}>{label}</p>
        )}
        {hint ? <p className={hintClass}>{hint}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Actions that remove something for good, apart from everything else and in red. */
function DangerZone({ children }: { children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-red-200 bg-surface dark:border-red-900/60">
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <h2 className="text-base font-semibold text-red-700 dark:text-red-300">Danger zone</h2>
        <p className="mt-1 text-sm leading-6 text-body">These cannot be undone.</p>
      </div>
      <div className="px-5 pb-5 sm:px-6 sm:pb-6">{children}</div>
    </section>
  );
}

/** "Saved" that appears beside the button and fades on its own. */
function SavedNote({ show, text = "Saved" }: { show: boolean; text?: string }) {
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 text-[13px] text-body transition-opacity duration-300 ${
        show ? "opacity-100" : "opacity-0"
      }`}
    >
      {show ? (
        <>
          <CheckCircleIcon weight="fill" className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          {text}
        </>
      ) : null}
    </span>
  );
}

function useFlash(duration = 2600) {
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(false), duration);
    return () => window.clearTimeout(timer);
  }, [duration, flash]);
  return [flash, () => setFlash(true)] as const;
}

function Avatar({ name, email, url, size = 56 }: { name: string; email: string; url: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const showImage = !broken && isDisplayableAvatar(url);
  return (
    <span
      className="flex flex-none items-center justify-center overflow-hidden rounded-full bg-subtle text-body ring-1 ring-hairline"
      style={{ width: size, height: size }}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="h-full w-full object-cover" onError={() => setBroken(true)} />
      ) : (
        <span className="text-base font-medium">{initialsOf(name, email)}</span>
      )}
    </span>
  );
}

/**
 * The chosen image, cropped to a square from its middle and scaled to
 * AVATAR_SIZE pixels, as a JPEG data URL small enough for the profile (avatar.ts).
 */
async function squarePicture(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (!side) throw new Error("empty image");
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    // A transparent PNG gets a white ground rather than JPEG's black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
    for (const quality of [0.85, 0.7, 0.5]) {
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= AVATAR_DATA_URL_MAX) return url;
    }
    throw new Error("too large");
  } finally {
    bitmap.close();
  }
}

/* ------------------------------------------------------------- the sections */

function ProfileSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { user, profile, isAdmin, saveUserProfile } = useAuth();
  const savedName = profile?.full_name ?? "";
  const savedAvatar = profile?.avatar_url ?? "";
  const email = profile?.email ?? user?.email ?? "";
  const [name, setName] = useState(savedName);
  const [avatar, setAvatar] = useState(savedAvatar);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, flashSaved] = useFlash();

  useEffect(() => setName(savedName), [savedName]);
  useEffect(() => setAvatar(savedAvatar), [savedAvatar]);

  const dirty = name.trim() !== savedName.trim() || avatar.trim() !== savedAvatar.trim();
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [pictureBusy, setPictureBusy] = useState(false);
  const [pictureError, setPictureError] = useState<string | null>(null);

  async function choosePicture(file: File | undefined) {
    if (!file) return;
    setPictureError(null);
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      setPictureError("Choose a JPEG, PNG, WebP or GIF image.");
      return;
    }
    if (file.size > AVATAR_SOURCE_MAX_BYTES) {
      setPictureError("That image is over 10 MB. Choose a smaller one.");
      return;
    }
    setPictureBusy(true);
    try {
      setAvatar(await squarePicture(file));
    } catch {
      setPictureError("That image couldn't be read. Try another file.");
    } finally {
      setPictureBusy(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await saveUserProfile({ full_name: name.trim(), avatar_url: avatar.trim() });
      flashSaved();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Your profile could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section
      title="Profile"
      description="How you appear in the workspace header and the account menu."
      footer={
        <>
          <div className="min-h-5 text-[13px]">
            {error ? (
              <span className="text-red-700 dark:text-red-300" role="alert">
                {error}
              </span>
            ) : dirty ? (
              <span className="text-mute">Unsaved changes</span>
            ) : (
              <SavedNote show={saved} />
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!dirty || saving}
              onClick={() => {
                setName(savedName);
                setAvatar(savedAvatar);
                setError(null);
                setPictureError(null);
              }}
              className={buttonClass("ghost", "sm")}
            >
              Discard
            </button>
            <button
              type="button"
              disabled={!dirty || saving || pictureBusy}
              onClick={() => void save()}
              className={buttonClass("primary", "sm")}
            >
              {saving ? "Saving…" : "Save profile"}
            </button>
          </div>
        </>
      }
    >
      <div className="flex items-center gap-4 pb-5 pt-4">
        <Avatar name={name} email={email} url={avatar.trim()} />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-ink">{name.trim() || email || "Your account"}</p>
          <p className="truncate text-[13px] text-mute">{email}</p>
          <span className={chipClass("neutral", "mt-1.5")}>{isAdmin ? "Admin" : "Member"}</span>
        </div>
      </div>
      <Row label="Display name" htmlFor="settings-name" hint="Your full name, or how colleagues know you.">
        <input
          id="settings-name"
          value={name}
          maxLength={120}
          autoComplete="name"
          onChange={(event) => setName(event.target.value)}
          placeholder="Your name"
          className={fieldClass}
        />
      </Row>
      <Row
        label="Picture"
        hint="A JPEG, PNG, WebP or GIF up to 10 MB. It is cropped to a square from the middle. Without one, your initials are shown."
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            id="settings-avatar"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              void choosePicture(event.target.files?.[0]);
              // The same file can be chosen again after a Discard.
              event.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={pictureBusy || saving}
            onClick={() => fileInput.current?.click()}
            className={buttonClass("secondary", "sm")}
          >
            <UploadIcon className="h-4 w-4" />
            {pictureBusy ? "Preparing…" : avatar.trim() ? "Replace picture" : "Upload picture"}
          </button>
          {avatar.trim() ? (
            <button
              type="button"
              disabled={pictureBusy || saving}
              onClick={() => {
                setAvatar("");
                setPictureError(null);
              }}
              className={buttonClass("ghost", "sm")}
            >
              Remove
            </button>
          ) : null}
        </div>
        {pictureError ? (
          <p className="mt-1.5 text-[13px] text-red-700 dark:text-red-300" role="alert">
            {pictureError}
          </p>
        ) : avatar.trim() !== savedAvatar.trim() ? (
          <p className={hintClass}>Save profile to keep it.</p>
        ) : null}
      </Row>
      <Row label="Email" hint="Your sign-in address. It cannot be changed here.">
        <p className="flex min-h-9 items-center truncate text-sm text-ink">{email || "Not available"}</p>
      </Row>
    </Section>
  );
}

/**
 * A password for an account that signs in with Google. It is added to the
 * same sign-in, so the email and password open this account, not a new one.
 */
function AddPasswordForm({ email }: { email: string }) {
  const { addPassword } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (done) {
    return (
      <p className="flex min-h-9 items-center gap-2 text-sm text-ink" role="status">
        <CheckIcon className="h-4 w-4 flex-none" />
        Password added. You can now sign in with Google or with {email} and this password.
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" disabled={!email} onClick={() => setOpen(true)} className={buttonClass("secondary", "sm")}>
        <KeyIcon className="h-4 w-4" />
        Add a password
      </button>
    );
  }

  const tooShort = password.length > 0 && password.length < MIN_NEW_PASSWORD_LENGTH;
  const mismatch = again.length > 0 && again !== password;
  const ready = password.length >= MIN_NEW_PASSWORD_LENGTH && again === password;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await addPassword(password);
      setPassword("");
      setAgain("");
      setDone(true);
    } catch (caught) {
      setError(friendlyAuthError(caught, "The password could not be added. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="grid max-w-sm gap-3" noValidate>
      {/* Lets a password manager save it against this address. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <div>
        <label htmlFor="settings-new-password" className={labelClass}>New password</label>
        <div className="relative mt-1.5">
          <input
            id="settings-new-password"
            type={show ? "text" : "password"}
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={tooShort}
            aria-describedby="settings-new-password-hint"
            className={`${fieldClass} pr-11 aria-[invalid=true]:border-red-500`}
          />
          <button
            type="button"
            onClick={() => setShow((value) => !value)}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-body transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/70"
          >
            {show ? <EyeSlashIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
          </button>
        </div>
        <p id="settings-new-password-hint" className={`mt-1.5 ${hintClass}`}>
          At least {MIN_NEW_PASSWORD_LENGTH} characters. Use one you don&apos;t use anywhere else.
        </p>
      </div>
      <div>
        <label htmlFor="settings-new-password-again" className={labelClass}>Type it again</label>
        <input
          id="settings-new-password-again"
          type={show ? "text" : "password"}
          autoComplete="new-password"
          value={again}
          onChange={(event) => setAgain(event.target.value)}
          aria-invalid={mismatch}
          className={`mt-1.5 ${fieldClass} aria-[invalid=true]:border-red-500`}
        />
        {mismatch ? <p className="mt-1.5 text-[13px] text-red-700 dark:text-red-300">The two passwords differ.</p> : null}
      </div>
      <p className={hintClass}>Google may ask you to confirm it&apos;s you first.</p>
      {error ? <p className="text-[13px] text-red-700 dark:text-red-300" role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!ready || busy} className={buttonClass("primary", "sm")}>
          {busy ? "Adding…" : "Add password"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => { setOpen(false); setPassword(""); setAgain(""); setError(null); }}
          className={buttonClass("secondary", "sm")}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function SecuritySection() {
  const router = useRouter();
  const { user, profile, isAdmin, resetPassword, signOut, session } = useAuth();
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [resetState, setResetState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [resetError, setResetError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const email = profile?.email ?? user?.email ?? "";
  const metadata = (user?.app_metadata ?? {}) as { provider?: string; sign_in_methods?: unknown };
  const methods = Array.isArray(metadata.sign_in_methods)
    ? metadata.sign_in_methods.filter((item): item is string => typeof item === "string")
    : metadata.provider && metadata.provider !== "firebase"
      ? [metadata.provider]
      : [];
  const labels = [...new Set(methods.map((method) => SIGN_IN_METHOD_LABELS[method] ?? "Papertrend account"))];
  // Without a method list the account may still have a password, so the reset
  // stays available rather than being hidden on a guess.
  const hasPassword = methods.length === 0 || methods.some((method) => method === "password" || method === "email");
  const confirmed = Boolean((user as { email_confirmed_at?: string | null; confirmed_at?: string | null } | null)?.confirmed_at ?? (user as { email_confirmed_at?: string | null } | null)?.email_confirmed_at);

  async function sendReset() {
    if (!email) return;
    setResetState("sending");
    setResetError(null);
    try {
      await resetPassword(email);
      setResetState("sent");
    } catch (error) {
      setResetState("error");
      setResetError(error instanceof Error ? error.message : "The reset email could not be sent.");
    }
  }

  async function deleteAccount() {
    if (!session?.access_token) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const response = await fetch("/api/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ confirmEmail: email }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Your account could not be deleted. Try again.");
      // The account is gone; the sign-in on this device goes with it.
      await signOut().catch(() => undefined);
      router.replace("/");
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Your account could not be deleted. Try again.");
      setDeleteBusy(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
      router.push("/login");
    } catch {
      setSigningOut(false);
    }
  }

  return (
    <>
    <Section title="Sign-in & security" description="How you get into Papertrend, and the session on this device.">
      <Row label="Signed in as">
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          <span className="truncate text-sm text-ink">{email || "Unknown"}</span>
          {confirmed ? <span className={chipClass("success")}>Verified</span> : null}
        </div>
      </Row>
      <Row label="Sign-in method" hint="Set when the account was created.">
        <p className="flex min-h-9 items-center text-sm text-ink">{labels.length ? labels.join(", ") : "Papertrend account"}</p>
      </Row>
      <Row
        label="Password"
        hint={
          hasPassword
            ? "We email you a link to choose a new password. The current one keeps working until you do."
            : "You sign in with Google. Add a password to also sign in with your email; it opens this same account."
        }
      >
        {hasPassword ? (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!email || resetState === "sending" || resetState === "sent"}
              onClick={() => void sendReset()}
              className={buttonClass("secondary", "sm")}
            >
              {resetState === "sending" ? "Sending…" : resetState === "sent" ? "Link sent" : "Email me a reset link"}
            </button>
            {resetState === "sent" ? (
              <span className="text-[13px] text-body" role="status">
                Check {email}.
              </span>
            ) : resetState === "error" ? (
              <span className="text-[13px] text-red-700 dark:text-red-300" role="alert">
                {resetError}
              </span>
            ) : null}
          </div>
        ) : (
          <AddPasswordForm email={email} />
        )}
      </Row>
      <Row label="Account">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-[13px] text-mute">Member since</dt>
            <dd className="mt-0.5 text-ink">{formatDate(user?.created_at) || "Not available"}</dd>
          </div>
          <div>
            <dt className="text-[13px] text-mute">Last sign-in</dt>
            <dd className="mt-0.5 text-ink">{formatDate(user?.last_sign_in_at) || "Not available"}</dd>
          </div>
          <div>
            <dt className="text-[13px] text-mute">Role</dt>
            <dd className="mt-0.5 text-ink">{isAdmin ? "Admin" : "Member"}</dd>
          </div>
        </dl>
      </Row>
      <Row label="This device" hint="Signs you out here. Your repositories and papers are not affected.">
        <button
          type="button"
          disabled={signingOut}
          onClick={() => void handleSignOut()}
          className={buttonClass("secondary", "sm")}
        >
          <LogoutIcon className="h-4 w-4" />
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </Row>
    </Section>
    <DangerZone>
      <Row
        label="Delete account"
        hint={
          isAdmin
            ? "An admin account can't be deleted here. Ask another admin to remove your admin role first."
            : "Deletes every repository, paper, PDF, analysis and chat in this account, then the account itself."
        }
      >
        <button
          type="button"
          disabled={isAdmin || !email}
          onClick={() => {
            setDeleteError(null);
            setDeleting(true);
          }}
          className={buttonClass("danger", "sm")}
        >
          <TrashIcon className="h-4 w-4" />
          Delete account…
        </button>
      </Row>
    </DangerZone>
    {deleting ? (
      <TypeToConfirmDialog
        title="Delete your account?"
        body={
          <>
            Every repository, paper, PDF, analysis and chat in <span className="font-medium text-ink">{email}</span> is
            deleted for good, then the account. Database backups keep a copy for up to 7 days. You would need a new invite
            code to come back.
          </>
        }
        phrase={email}
        phraseLabel="your email"
        caseInsensitive
        confirmLabel="Delete my account"
        busyLabel="Deleting…"
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => setDeleting(false)}
        onConfirm={() => void deleteAccount()}
      />
    ) : null}
    </>
  );
}

const THEME_CHOICES: Array<{
  id: ThemePreference;
  label: string;
  hint: string;
  icon: (props: { className?: string }) => JSX.Element;
}> = [
  { id: "light", label: "Light", hint: "Dark text on white", icon: SunIcon },
  { id: "dark", label: "Dark", hint: "Light text on black", icon: MoonIcon },
  { id: "system", label: "System", hint: "Matches your device", icon: MonitorIcon },
];

/** A small painted swatch of each theme, not a screenshot. */
function ThemeSwatch({ id }: { id: ThemePreference }) {
  const pane = (dark: boolean) => (
    <span className={`flex h-full flex-1 flex-col gap-1.5 p-2.5 ${dark ? "bg-[#000000]" : "bg-[#fafafa]"}`}>
      <span className={`h-1.5 w-8 rounded-full ${dark ? "bg-[#ededed]" : "bg-[#171717]"}`} />
      <span className={`flex-1 rounded-md border ${dark ? "border-[#1f1f1f] bg-[#0a0a0a]" : "border-[#e8e8e8] bg-white"}`}>
        <span className={`m-1.5 block h-1 w-3/4 rounded-full ${dark ? "bg-[#2e2e2e]" : "bg-[#e8e8e8]"}`} />
        <span className={`mx-1.5 block h-1 w-1/2 rounded-full ${dark ? "bg-[#2e2e2e]" : "bg-[#e8e8e8]"}`} />
      </span>
    </span>
  );
  return (
    <span aria-hidden="true" className="flex h-20 overflow-hidden rounded-lg border border-hairline">
      {id === "system" ? (
        <>
          {pane(false)}
          {pane(true)}
        </>
      ) : (
        pane(id === "dark")
      )}
    </span>
  );
}

function AppearanceSection() {
  const { preference, hydrated, setPreference } = useTheme();
  return (
    <Section title="Appearance" description="Applies on this device straight away, and every time you come back.">
      <div role="radiogroup" aria-label="Theme" className="grid gap-3 pt-4 sm:grid-cols-3">
        {THEME_CHOICES.map((choice) => {
          const selected = hydrated && preference === choice.id;
          const Icon = choice.icon;
          return (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setPreference(choice.id)}
              className={`rounded-xl border bg-surface p-2 text-left transition-[border-color,box-shadow,background-color] duration-150 ${
                selected
                  ? "border-ink shadow-[0_0_0_1px_rgb(var(--ink))]"
                  : "border-hairline hover:border-hairline-strong hover:bg-subtle"
              }`}
            >
              <ThemeSwatch id={choice.id} />
              <span className="flex items-center justify-between gap-2 px-1.5 pb-1 pt-3">
                <span className="flex items-center gap-2 text-sm font-medium text-ink">
                  <Icon className="h-4 w-4 text-body" />
                  {choice.label}
                </span>
                <span
                  aria-hidden="true"
                  className={`flex h-4 w-4 items-center justify-center rounded-full transition-colors duration-150 ${
                    selected ? "bg-ink text-canvas" : "border border-hairline-strong"
                  }`}
                >
                  {selected ? <CheckIcon weight="bold" className="h-2.5 w-2.5" /> : null}
                </span>
              </span>
              <span className="block px-1.5 pb-1 text-[13px] text-mute">{choice.hint}</span>
            </button>
          );
        })}
      </div>
      <p className={`${hintClass} mt-4`}>
        The theme is stored in this browser. Reduced motion follows your device&apos;s accessibility setting.
      </p>
    </Section>
  );
}

function RepositorySection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const router = useRouter();
  const { session } = useAuth();
  const { isAdmin } = useAuth();
  const { currentProject, renameProject, refreshAllProjects, setSelectedProjectId } = useWorkspaceProfile();
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function deleteRepository() {
    if (!currentProject || !session?.access_token) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/workspace/projects/${encodeURIComponent(currentProject.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ confirmName: currentProject.name }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "The repository could not be deleted. Try again.");
      onDirtyChange(false);
      setSelectedProjectId(null);
      await refreshAllProjects().catch(() => undefined);
      router.replace("/workspaces");
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "The repository could not be deleted. Try again.");
      setDeleteBusy(false);
    }
  }
  const savedName = currentProject?.name ?? "";
  const savedDescription = currentProject?.description ?? "";
  const [name, setName] = useState(savedName);
  const [description, setDescription] = useState(savedDescription);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, flashSaved] = useFlash();
  const [copied, flashCopied] = useFlash(1600);

  useEffect(() => setName(savedName), [savedName]);
  useEffect(() => setDescription(savedDescription), [savedDescription]);

  const dirty = name.trim() !== savedName.trim() || description.trim() !== savedDescription.trim();
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const nameMissing = !name.trim();

  async function save() {
    if (!currentProject || nameMissing) return;
    setSaving(true);
    setError(null);
    try {
      await renameProject(currentProject.id, name.trim(), description.trim() || null);
      flashSaved();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "The repository could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function copyId() {
    if (!currentProject) return;
    try {
      await navigator.clipboard.writeText(currentProject.id);
      flashCopied();
    } catch {
      // Clipboard access can be refused; the ID stays selectable on screen.
    }
  }

  if (currentProject?.can_edit === false) {
    // Someone else's repository shared with everyone (shared-repositories.ts):
    // what it is, and nothing to change.
    return (
      <Section title="General" description="This repository is shared with every Papertrend account by its owner.">
        <div className="pt-1" />
        <SharedRepositoryNote className="pb-2" />
        <Row label="Name">
          <p className="flex min-h-9 items-center text-sm text-ink">{currentProject.name}</p>
        </Row>
        {currentProject.description?.trim() ? (
          <Row label="Description">
            <p className="text-sm leading-6 text-ink">{currentProject.description}</p>
          </Row>
        ) : null}
        <Row label="Repository ID" hint="Quote this when you report a problem with this repository.">
          <div className="flex min-w-0 items-center gap-2">
            <code className="min-w-0 truncate rounded-md bg-subtle px-2 py-1.5 font-mono text-xs text-body">
              {currentProject.id}
            </code>
            <button type="button" onClick={() => void copyId()} className={buttonClass("ghost", "sm", "flex-none")}>
              {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </Row>
        <Row label="Other repositories" hint="Your own repositories keep their own papers, dashboard and chat.">
          <Link href="/workspaces" className={buttonClass("secondary", "sm")}>
            Switch or create a repository
            <ArrowRightIcon className="h-3.5 w-3.5" />
          </Link>
        </Row>
      </Section>
    );
  }

  if (!currentProject) {
    return (
      <Section title="General" description="Open a repository to change its settings.">
        <Link href="/workspaces" className={buttonClass("secondary", "sm", "mt-4")}>
          Choose a repository
          <ArrowRightIcon className="h-4 w-4" />
        </Link>
      </Section>
    );
  }

  return (
    <>
    <Section
      title="General"
      description="How this repository is named and described wherever it appears."
      footer={
        <>
          <div className="min-h-5 text-[13px]">
            {error ? (
              <span className="text-red-700 dark:text-red-300" role="alert">
                {error}
              </span>
            ) : dirty ? (
              <span className="text-mute">Unsaved changes</span>
            ) : (
              <SavedNote show={saved} />
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!dirty || saving}
              onClick={() => {
                setName(savedName);
                setDescription(savedDescription);
                setError(null);
              }}
              className={buttonClass("ghost", "sm")}
            >
              Discard
            </button>
            <button
              type="button"
              disabled={!dirty || saving || nameMissing}
              onClick={() => void save()}
              className={buttonClass("primary", "sm")}
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </>
      }
    >
      <div className="pt-1" />
      <Row label="Name" htmlFor="settings-repo-name" hint="Shown in the header, the repository list and exports.">
        <input
          id="settings-repo-name"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={nameMissing}
          className={`${fieldClass} aria-[invalid=true]:border-red-500`}
        />
        {nameMissing ? (
          <p className="mt-1.5 text-[13px] text-red-700 dark:text-red-300">A repository needs a name.</p>
        ) : null}
      </Row>
      <Row
        label="Description"
        htmlFor="settings-repo-description"
        hint="One or two sentences on what the collection is for. Shown under the name on the repository's home."
      >
        <textarea
          id="settings-repo-description"
          value={description}
          rows={3}
          maxLength={500}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="For example: Thai EFL research on speaking assessment, 2010 to 2025."
          className={`${fieldClass} resize-y leading-6`}
        />
        <p className={`${hintClass} text-right tabular-nums`}>{description.length}/500</p>
      </Row>
      <Row label="Repository ID" hint="Quote this when you report a problem with this repository.">
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 truncate rounded-md bg-subtle px-2 py-1.5 font-mono text-xs text-body">
            {currentProject.id}
          </code>
          <button type="button" onClick={() => void copyId()} className={buttonClass("ghost", "sm", "flex-none")}>
            {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </Row>
      <Row label="Created">
        <p className="flex min-h-9 items-center text-sm text-ink">{formatDate(currentProject.created_at) || "Not available"}</p>
      </Row>
      <Row label="Other repositories" hint="Each repository keeps its own papers, dashboard and chat.">
        <Link href="/workspaces" className={buttonClass("secondary", "sm")}>
          Switch or create a repository
          <ArrowRightIcon className="h-3.5 w-3.5" />
        </Link>
      </Row>
      {isAdmin ? <SharingRow /> : null}
    </Section>
    <DangerZone>
      <Row
        label="Delete repository"
        hint="Deletes this repository with all its papers, PDFs, analysis, Tables and maps. Chats stay in your account."
      >
        <button
          type="button"
          onClick={() => {
            setDeleteError(null);
            setDeleting(true);
          }}
          className={buttonClass("danger", "sm")}
        >
          <TrashIcon className="h-4 w-4" />
          Delete repository…
        </button>
      </Row>
    </DangerZone>
    {deleting ? (
      <TypeToConfirmDialog
        title={`Delete ${currentProject.name}?`}
        body={
          <>
            Its papers, their PDFs and analysis, its Tables, maps and research areas are deleted for good. A paper copied
            into another repository stays there. Database backups keep a copy for up to 7 days.
          </>
        }
        phrase={currentProject.name}
        phraseLabel="the repository's name"
        confirmLabel="Delete repository"
        busyLabel="Deleting…"
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => setDeleting(false)}
        onConfirm={() => void deleteRepository()}
      />
    ) : null}
    </>
  );
}

/**
 * Admins only: share the open repository with every account, or stop
 * (shared-repositories.ts). Everyone can then read it and ask about it; it
 * stays this account's alone to change, and no paper is copied.
 */
function SharingRow() {
  const { session } = useAuth();
  const { currentProject, refreshAllProjects } = useWorkspaceProfile();
  const [confirm, confirmDialog] = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!currentProject) return null;
  const shared = currentProject.shared_with_all === true;

  async function change(next: boolean) {
    if (!currentProject || !session?.access_token) return;
    const ok = await confirm(
      next
        ? {
            title: `Share ${currentProject.name} with everyone?`,
            body: "Every Papertrend account can then open it, read its papers and ask about them. Only you can add, change or delete anything in it. No paper is copied.",
            confirmLabel: "Share with everyone",
          }
        : {
            title: `Stop sharing ${currentProject.name}?`,
            body: "Other accounts can no longer open it. Their chats about it stay in their accounts, but can no longer read its papers.",
            confirmLabel: "Stop sharing",
            tone: "danger",
          }
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/workspace/projects/${encodeURIComponent(currentProject.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ sharedWithAll: next }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "The repository could not be shared right now. Try again.");
      await refreshAllProjects().catch(() => undefined);
    } catch (changeError) {
      setError(changeError instanceof Error ? changeError.message : "The repository could not be shared right now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Row
      label="Shared with everyone"
      hint="Every account can read it and ask about it; only you change it. Nothing is copied, so it takes no one else's storage."
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className={chipClass(shared ? "success" : "neutral")} data-testid="sharing-state">
          {shared ? "Shared with everyone" : "Only you"}
        </span>
        <button
          type="button"
          disabled={busy || !session?.access_token}
          onClick={() => void change(!shared)}
          className={buttonClass("secondary", "sm")}
        >
          {busy ? "Saving…" : shared ? "Stop sharing" : "Share with everyone"}
        </button>
      </div>
      {error ? (
        <p className="mt-1.5 text-[13px] text-red-700 dark:text-red-300" role="alert">
          {error}
        </p>
      ) : null}
      {confirmDialog}
    </Row>
  );
}

type ReclassificationJob = {
  id: string;
  status: string;
  total_items: number;
  processed_items: number;
  failed_items: number;
  error_message?: string | null;
};

function AnalysisSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { currentProject, allProjects, updateProjectAnalysisProfile } = useWorkspaceProfile();
  const { session } = useAuth();
  const [profileDraft, setProfileDraft] = useState<ProjectAnalysisProfile>(createGeneralAnalysisProfile);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [classificationCoverage, setClassificationCoverage] = useState({ classified: 0, previousProfile: 0, unclassified: 0, failed: 0 });
  const [coverageRevision, setCoverageRevision] = useState(0);
  const [reclassificationJob, setReclassificationJob] = useState<ReclassificationJob | null>(null);
  const [reclassificationBusy, setReclassificationBusy] = useState(false);
  const currentProjectId = currentProject?.id ?? null;
  const reclassificationJobId = reclassificationJob?.id ?? null;
  const reclassificationJobStatus = reclassificationJob?.status ?? null;

  const savedProjectProfile = useMemo(
    () => currentProject?.analysis_profile ?? createGeneralAnalysisProfile(),
    [currentProject]
  );
  const profileDirty = JSON.stringify(profileDraft) !== JSON.stringify(savedProjectProfile);
  const jobRunning = Boolean(reclassificationJob && ["queued", "processing"].includes(reclassificationJob.status));
  const needsReclassification = classificationCoverage.previousProfile + classificationCoverage.unclassified;
  const analyzedTotal = classificationCoverage.classified + needsReclassification;

  useEffect(() => onDirtyChange(profileDirty), [onDirtyChange, profileDirty]);

  useEffect(() => {
    setProfileDraft(savedProjectProfile);
    setProfileError(null);
  }, [savedProjectProfile]);

  useEffect(() => {
    if (!currentProjectId || !session?.access_token) return;
    fetch(`/api/workspace/projects/${encodeURIComponent(currentProjectId)}/analysis-profile`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
    }).then(async (response) => {
      const payload = await response.json() as { coverage?: typeof classificationCoverage };
      if (response.ok && payload.coverage) setClassificationCoverage(payload.coverage);
    }).catch(() => undefined);
  }, [coverageRevision, currentProjectId, session?.access_token]);

  async function saveAnalysisProfile() {
    if (!currentProject) return;
    setSavingProfile(true);
    setProfileError(null);
    try {
      const normalized = sanitizeProjectAnalysisProfile(profileDraft);
      await updateProjectAnalysisProfile(currentProject.id, normalized);
      setProfileDraft(normalized);
      setCoverageRevision((revision) => revision + 1);
      setMessage("Saved. New uploads use this profile straight away.");
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : "Could not save the analysis profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function startReclassification() {
    if (!currentProject || !session?.access_token || profileDirty) return;
    setReclassificationBusy(true);
    setProfileError(null);
    try {
      const response = await fetch(`/api/workspace/projects/${encodeURIComponent(currentProject.id)}/reclassify`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const payload = await response.json() as { jobId?: string; error?: string };
      if (!response.ok || !payload.jobId) throw new Error(payload.error ?? "Could not start reclassification.");
      setReclassificationJob({ id: payload.jobId, status: "queued", total_items: 0, processed_items: 0, failed_items: 0 });
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : "Could not start reclassification.");
    } finally {
      setReclassificationBusy(false);
    }
  }

  async function updateReclassification(action: "cancel" | "retry") {
    if (!currentProject || !session?.access_token || !reclassificationJob) return;
    setReclassificationBusy(true);
    setProfileError(null);
    try {
      const response = await fetch(`/api/workspace/projects/${encodeURIComponent(currentProject.id)}/reclassify/${encodeURIComponent(reclassificationJob.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ action }),
      });
      const payload = await response.json() as { job?: ReclassificationJob; error?: string };
      if (!response.ok || !payload.job) throw new Error(payload.error ?? `Could not ${action} reclassification.`);
      setReclassificationJob(payload.job);
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : `Could not ${action} reclassification.`);
    } finally {
      setReclassificationBusy(false);
    }
  }

  useEffect(() => {
    if (!currentProjectId || !session?.access_token || !reclassificationJobId || !reclassificationJobStatus || !["queued", "processing"].includes(reclassificationJobStatus)) return;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`/api/workspace/projects/${encodeURIComponent(currentProjectId)}/reclassify/${encodeURIComponent(reclassificationJobId)}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        const payload = await response.json() as { job?: ReclassificationJob };
        if (response.ok && payload.job) {
          setReclassificationJob(payload.job);
          if (payload.job.status === "succeeded") setClassificationCoverage((current) => ({ ...current, classified: payload.job!.total_items, previousProfile: 0, unclassified: 0 }));
        }
      } catch {
        // A transient refresh failure should not change or cancel the server job.
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [currentProjectId, reclassificationJobId, reclassificationJobStatus, session?.access_token]);

  const coverage: Array<[string, number, string]> = [
    ["Classified", classificationCoverage.classified, "with the current profile"],
    ["Previous profile", classificationCoverage.previousProfile, "classified before the last change"],
    ["Unclassified", classificationCoverage.unclassified, "not yet given a research area"],
    ["Failed analyses", classificationCoverage.failed, "cannot be classified until re-analyzed"],
  ];
  const jobPercent = reclassificationJob?.total_items
    ? Math.round((reclassificationJob.processed_items / reclassificationJob.total_items) * 100)
    : 2;

  if (currentProject?.can_edit === false) {
    // Someone else's repository shared with everyone: its profile is read here, and changed only by its owner.
    return (
      <Section
        title="Analysis & classification"
        description="How this shared repository's papers are sorted into research areas. Only its owner changes the profile."
      >
        <div className="pt-1" />
        <SharedRepositoryNote className="pb-2" />
        <Row label="Profile">
          <p className="flex min-h-9 items-center text-sm text-ink">{savedProjectProfile.displayName}</p>
        </Row>
        <Row label="Papers classified">
          <p className="flex min-h-9 items-center text-sm tabular-nums text-ink">
            {classificationCoverage.classified.toLocaleString()} of {analyzedTotal.toLocaleString()}
          </p>
        </Row>
      </Section>
    );
  }

  return (
    <div className="space-y-6">
      <Section
        title="Analysis & classification"
        description="This profile belongs to this repository. A change applies to new uploads at once; papers already analyzed keep their research area until you reclassify them."
        footer={
          <>
            <div className="min-h-5 text-[13px]">
              {profileDirty ? (
                <span className="text-mute">Unsaved changes</span>
              ) : message ? (
                <span className="inline-flex items-center gap-1.5 text-body" role="status">
                  <CheckCircleIcon weight="fill" className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  {message}
                </span>
              ) : (
                <span className="text-mute">
                  {savedProjectProfile.displayName}
                  {currentProject?.analysis_profile_updated_at
                    ? ` · saved ${formatDate(currentProject.analysis_profile_updated_at)}`
                    : ""}
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!profileDirty || savingProfile}
                onClick={() => {
                  setProfileDraft(savedProjectProfile);
                  setProfileError(null);
                }}
                className={buttonClass("ghost", "sm")}
              >
                Discard
              </button>
              <button
                type="button"
                disabled={!profileDirty || savingProfile || !currentProject}
                onClick={() => void saveAnalysisProfile()}
                className={buttonClass("primary", "sm")}
              >
                {savingProfile ? "Saving…" : "Save profile"}
              </button>
            </div>
          </>
        }
      >
        <div className="pt-5">
          <AnalysisProfileEditor
            value={profileDraft}
            onChange={(next) => {
              setProfileDraft(next);
              setProfileError(null);
              setMessage(null);
            }}
            templates={allProjects
              .filter((project) => project.id !== currentProject?.id && project.analysis_profile)
              .map((project) => ({ projectId: project.id, projectName: project.name, profile: project.analysis_profile! }))}
            error={profileError}
          />
        </div>
      </Section>

      <Section
        title="Existing papers"
        description="Reclassifying reads each analyzed paper again against the saved profile. It does not re-run the full analysis, and the previous research areas stay in place until every paper has a new one."
      >
        <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-hairline bg-hairline sm:grid-cols-4">
          {coverage.map(([label, value, hint]) => (
            <div key={label} className="bg-surface px-4 py-3.5">
              <dt className="text-[13px] text-mute">{label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-ink">{value.toLocaleString()}</dd>
              <dd className="mt-0.5 text-xs leading-4 text-mute">{hint}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] leading-5 text-body">
            {profileDirty
              ? "Save the profile first, so papers are classified against what you see."
              : needsReclassification > 0
                ? `${needsReclassification} of ${analyzedTotal} paper${analyzedTotal === 1 ? "" : "s"} use an earlier profile or none. Reclassifying reads all ${analyzedTotal} again, so every paper uses the same one.`
                : "Every analyzed paper already uses the current profile."}
          </p>
          <button
            type="button"
            disabled={profileDirty || savingProfile || reclassificationBusy || needsReclassification === 0 || jobRunning}
            onClick={() => void startReclassification()}
            className={buttonClass("secondary", "sm")}
          >
            {reclassificationBusy ? "Starting…" : jobRunning ? "Reclassifying…" : "Reclassify existing papers"}
          </button>
        </div>

        {reclassificationJob ? (
          <div className="mt-4 rounded-xl bg-subtle px-4 py-3.5" role="status">
            <div className="flex justify-between gap-3 text-[13px] text-body">
              <span>
                {reclassificationJob.status === "succeeded"
                  ? "Published. Every paper now uses the current profile."
                  : reclassificationJob.status === "failed"
                    ? "Stopped. The previous research areas are kept."
                    : reclassificationJob.status === "canceled"
                      ? "Canceled. The previous research areas are kept."
                      : "Classifying analyzed papers…"}
              </span>
              <span className="tabular-nums text-mute">
                {reclassificationJob.processed_items}/{reclassificationJob.total_items || "..."}
              </span>
            </div>
            <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-hairline">
              <div
                className="h-full origin-left rounded-full bg-ink transition-transform duration-500 ease-out-expo"
                style={{ transform: `scaleX(${jobPercent / 100})` }}
              />
            </div>
            {reclassificationJob.error_message ? (
              <p className="mt-2 text-xs text-red-700 dark:text-red-300">{reclassificationJob.error_message}</p>
            ) : null}
            <div className="mt-3 flex justify-end">
              {jobRunning ? (
                <button type="button" disabled={reclassificationBusy} onClick={() => void updateReclassification("cancel")} className={buttonClass("ghost", "sm")}>
                  Cancel reclassification
                </button>
              ) : reclassificationJob.status === "failed" ? (
                <button type="button" disabled={reclassificationBusy} onClick={() => void updateReclassification("retry")} className={buttonClass("secondary", "sm")}>
                  Retry failed papers
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Section>
    </div>
  );
}

/* ---------------------------------------------------------------- the page */

/* ---------------------------------------------------------- invite codes */

type InviteSummary = {
  id: string;
  label: string;
  boundEmail: string | null;
  maxUses: number;
  useCount: number;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  status: "active" | "used" | "expired" | "revoked";
  redeemedBy: string[];
};

const INVITE_STATUS: Record<InviteSummary["status"], { tone: ChipTone; label: string }> = {
  active: { tone: "success", label: "Active" },
  used: { tone: "neutral", label: "Used" },
  expired: { tone: "warning", label: "Expired" },
  revoked: { tone: "danger", label: "Revoked" },
};

const INVITE_EXPIRY_CHOICES = [1, 3, 7, 14, 30, 60, 90];

/**
 * Admins only (the server checks the role on every request; this section is
 * merely hidden from others). A new code is shown once: the server keeps only
 * its hash, so it cannot be listed again.
 */
const INVITES_PER_PAGE = 10;

function InviteCodesSection() {
  const { session } = useAuth();
  const [confirm, confirmDialog] = useConfirm();
  const token = session?.access_token;
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [email, setEmail] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const [expiresInDays, setExpiresInDays] = useState(14);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  // The codes, ten to a page, newest first.
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil((invites?.length ?? 0) / INVITES_PER_PAGE));
  useEffect(() => {
    if (page > pageCount - 1) setPage(pageCount - 1);
  }, [page, pageCount]);
  const pageInvites = (invites ?? []).slice(page * INVITES_PER_PAGE, (page + 1) * INVITES_PER_PAGE);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(null);
    try {
      const response = await fetch("/api/admin/invites", { headers: { Authorization: `Bearer ${token}` } });
      const payload = (await response.json().catch(() => ({}))) as { invites?: InviteSummary[]; error?: string };
      if (!response.ok || !payload.invites) throw new Error(payload.error ?? "Invite codes can't be loaded right now.");
      setInvites(payload.invites);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Invite codes can't be loaded right now.");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    setCreating(true);
    setCreateError(null);
    setNewCode(null);
    setCopied(null);
    try {
      const response = await fetch("/api/admin/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ label, email, maxUses, expiresInDays }),
      });
      const payload = (await response.json().catch(() => ({}))) as { code?: string; invite?: InviteSummary; error?: string };
      if (!response.ok || !payload.code || !payload.invite) {
        throw new Error(payload.error ?? "The invite code couldn't be made right now.");
      }
      const created = payload.invite;
      setNewCode(payload.code);
      setInvites((current) => [created, ...(current ?? [])]);
      // Back to the first page, where the new code is.
      setPage(0);
      setLabel("");
      setEmail("");
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "The invite code couldn't be made right now.");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(invite: InviteSummary) {
    if (!token) return;
    const name = invite.label ? `“${invite.label}”` : "this invite code";
    if (
      !(await confirm({
        title: `Revoke ${name}?`,
        body: "It stops working at once. Accounts it already created keep working.",
        confirmLabel: "Revoke",
        tone: "danger",
      }))
    )
      return;
    setRevoking(invite.id);
    try {
      const response = await fetch(`/api/admin/invites/${encodeURIComponent(invite.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = (await response.json().catch(() => ({}))) as { invite?: InviteSummary; error?: string };
      if (!response.ok || !payload.invite) throw new Error(payload.error ?? "The invite code couldn't be revoked.");
      const revoked = payload.invite;
      setInvites((current) => (current ?? []).map((item) => (item.id === invite.id ? revoked : item)));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "The invite code couldn't be revoked.");
    } finally {
      setRevoking(null);
    }
  }

  async function copy(kind: "code" | "link") {
    if (!newCode) return;
    // The link carries the code after "#", which browsers never send to a server.
    const text = kind === "code" ? newCode : `${window.location.origin}/login#invite=${newCode}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className="space-y-6">
      <Section
        title="Invite codes"
        description="Papertrend is invite-only: a new account needs one of these codes. People who already have an account are not affected."
      >
        <form onSubmit={(event) => void create(event)}>
          <Row label="Note" hint="For you: who the code is for, or where you shared it." htmlFor="invite-label">
            <input
              id="invite-label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              maxLength={80}
              className={`${fieldClass} h-10`}
              placeholder="e.g. Thesis group, October"
            />
          </Row>
          <Row
            label="Only for this email"
            hint="Optional. The code then works only for someone signed in with this address, once it is verified."
            htmlFor="invite-email"
          >
            <input
              id="invite-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={254}
              autoComplete="off"
              spellCheck={false}
              className={`${fieldClass} h-10`}
              placeholder="Anyone with the code"
            />
          </Row>
          <Row label="Uses" hint="How many new accounts the code can create, 1 to 50." htmlFor="invite-uses">
            <input
              id="invite-uses"
              type="number"
              min={1}
              max={50}
              value={maxUses}
              onChange={(event) => setMaxUses(Math.min(50, Math.max(1, Number(event.target.value) || 1)))}
              className={`${fieldClass} h-10 w-28`}
            />
          </Row>
          <Row label="Expires after" hint="An unused code stops working after this." htmlFor="invite-expiry">
            <select
              id="invite-expiry"
              value={expiresInDays}
              onChange={(event) => setExpiresInDays(Number(event.target.value))}
              className={`${fieldClass} h-10 w-40`}
            >
              {INVITE_EXPIRY_CHOICES.map((days) => (
                <option key={days} value={days}>
                  {days === 1 ? "1 day" : `${days} days`}
                </option>
              ))}
            </select>
          </Row>
          <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-5">
            <button type="submit" disabled={creating || !token} className={buttonClass("primary", "sm")}>
              {creating ? "Creating…" : "Create invite code"}
            </button>
            {createError ? (
              <span className="text-[13px] text-red-700 dark:text-red-300" role="alert">
                {createError}
              </span>
            ) : null}
          </div>
        </form>
        {newCode ? (
          <div className="mt-5 rounded-lg border border-hairline bg-subtle px-4 py-4" role="status">
            <p className="text-sm font-medium text-ink">New invite code</p>
            <p className="mt-2 select-all break-all font-mono text-lg tracking-wider text-ink">{newCode}</p>
            <p className="mt-1.5 text-[13px] leading-5 text-body">
              Copy it now and send it privately. Papertrend keeps only a scrambled form of it, so it can&apos;t be
              shown again.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void copy("code")} className={buttonClass("secondary", "sm")}>
                <CopyIcon className="h-4 w-4" />
                {copied === "code" ? "Copied" : "Copy code"}
              </button>
              <button type="button" onClick={() => void copy("link")} className={buttonClass("secondary", "sm")}>
                <CopyIcon className="h-4 w-4" />
                {copied === "link" ? "Copied" : "Copy invite link"}
              </button>
              <button type="button" onClick={() => setNewCode(null)} className={buttonClass("ghost", "sm")}>
                Done
              </button>
            </div>
          </div>
        ) : null}
      </Section>

      <Section
        title="Codes you have made"
        description="Newest first. Revoking a code stops it working; accounts it created keep working."
      >
        {loadError ? (
          <p className="text-[13px] text-red-700 dark:text-red-300" role="alert">
            {loadError}
          </p>
        ) : null}
        {invites === null && !loadError ? (
          <div className="space-y-2" role="status" aria-label="Loading invite codes">
            <span className="skeleton block h-14 w-full rounded-lg" />
            <span className="skeleton block h-14 w-full rounded-lg" />
          </div>
        ) : null}
        {invites && invites.length === 0 ? <p className="text-sm text-body">No invite codes yet.</p> : null}
        {invites && invites.length > 0 ? (
          <ul className="divide-y divide-hairline">
            {pageInvites.map((invite) => {
              const status = INVITE_STATUS[invite.status];
              return (
                <li key={invite.id} className="flex flex-wrap items-start justify-between gap-3 py-3.5 first:pt-0">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                      <span className="truncate">{invite.label || "No note"}</span>
                      <span className={chipClass(status.tone)}>{status.label}</span>
                    </p>
                    <p className="mt-1 flex flex-wrap gap-x-3 text-[13px] leading-5 text-body">
                      <span>
                        Used {invite.useCount} of {invite.maxUses}
                      </span>
                      {invite.boundEmail ? <span>Only for {invite.boundEmail}</span> : null}
                      <span>Made {formatDate(invite.createdAt)}</span>
                      {invite.status === "active" ? <span>Expires {formatDate(invite.expiresAt)}</span> : null}
                    </p>
                    {invite.redeemedBy.length ? (
                      <p className="mt-0.5 break-all text-[13px] leading-5 text-mute">
                        Joined: {invite.redeemedBy.join(", ")}
                      </p>
                    ) : null}
                  </div>
                  {invite.status === "active" ? (
                    <button
                      type="button"
                      disabled={revoking === invite.id}
                      onClick={() => void revoke(invite)}
                      className={buttonClass("secondary", "sm")}
                    >
                      {revoking === invite.id ? "Revoking…" : "Revoke"}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {invites && invites.length > INVITES_PER_PAGE ? (
          <nav
            aria-label="Invite code pages"
            className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3.5"
          >
            <p className="text-[13px] tabular-nums text-mute">
              {page * INVITES_PER_PAGE + 1}–{Math.min((page + 1) * INVITES_PER_PAGE, invites.length)} of {invites.length}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setPage((current) => Math.max(0, current - 1))}
                className={buttonClass("secondary", "sm")}
              >
                Newer
              </button>
              <span className="text-[13px] tabular-nums text-body" aria-live="polite">
                Page {page + 1} of {pageCount}
              </span>
              <button
                type="button"
                disabled={page >= pageCount - 1}
                onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
                className={buttonClass("secondary", "sm")}
              >
                Older
              </button>
            </div>
          </nav>
        ) : null}
      </Section>
      {confirmDialog}
    </div>
  );
}

/* ------------------------------------------------------- access requests */

type AccessRequestView = {
  id: string;
  name: string;
  email: string;
  affiliation: string;
  intendedUse: string;
  status: "pending" | "invited" | "declined";
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  inviteStatus: InviteSummary["status"] | null;
};

const REQUEST_STATUS: Record<AccessRequestView["status"], { tone: ChipTone; label: string }> = {
  pending: { tone: "warning", label: "Waiting" },
  invited: { tone: "success", label: "Invited" },
  declined: { tone: "neutral", label: "Declined" },
};

const SENT_CODE_STATUS: Record<InviteSummary["status"], string> = {
  active: "code not used yet",
  used: "joined",
  expired: "code expired unused",
  revoked: "code revoked",
};

/** The email an admin sends with a new code. The link carries the code after "#", which never reaches a server. */
function inviteEmailHref(request: AccessRequestView, code: string, origin: string): string {
  const subject = "Your Papertrend invite";
  const body = [
    `Hello ${request.name},`,
    "",
    "Thanks for asking to try Papertrend. Here is your invite code:",
    "",
    code,
    "",
    `Sign in with ${request.email} at ${origin}/login#invite=${code} and the code is filled in for you. It works once, for that address.`,
  ].join("\n");
  return `mailto:${encodeURIComponent(request.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * Admins only: requests from the public Request access page (docs/32, 4.1).
 * Inviting makes a one-use code bound to the request's email; the code is
 * shown once, with an email ready to send.
 */
function AccessRequestsSection() {
  const { session } = useAuth();
  const [confirm, confirmDialog] = useConfirm();
  const token = session?.access_token;
  const [requests, setRequests] = useState<AccessRequestView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState<{ request: AccessRequestView; code: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setError(null);
    try {
      const response = await fetch("/api/admin/access-requests", { headers: { Authorization: `Bearer ${token}` } });
      const payload = (await response.json().catch(() => ({}))) as { requests?: AccessRequestView[]; error?: string };
      if (!response.ok || !payload.requests) throw new Error(payload.error ?? "Access requests can't be loaded right now.");
      setRequests(payload.requests);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Access requests can't be loaded right now.");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  function replace(updated: AccessRequestView) {
    setRequests((current) => (current ?? []).map((item) => (item.id === updated.id ? updated : item)));
  }

  async function answer(request: AccessRequestView, action: "invite" | "decline") {
    if (!token) return;
    if (
      action === "decline" &&
      !(await confirm({ title: `Decline the request from ${request.name}?`, body: "They are not told.", confirmLabel: "Decline", tone: "danger" }))
    )
      return;
    setBusy(request.id);
    setError(null);
    setSent(null);
    setCopied(false);
    try {
      const response = await fetch(`/api/admin/access-requests/${encodeURIComponent(request.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action }),
      });
      const payload = (await response.json().catch(() => ({}))) as { request?: AccessRequestView; code?: string; error?: string };
      if (!response.ok || !payload.request) throw new Error(payload.error ?? "The request couldn't be answered right now.");
      replace(payload.request);
      if (payload.code) setSent({ request: payload.request, code: payload.code });
    } catch (answerError) {
      setError(answerError instanceof Error ? answerError.message : "The request couldn't be answered right now.");
      void load();
    } finally {
      setBusy(null);
    }
  }

  async function remove(request: AccessRequestView) {
    if (!token) return;
    if (
      !(await confirm({
        title: `Delete the request from ${request.name}?`,
        body: "Their details are removed at once.",
        confirmLabel: "Delete",
        tone: "danger",
      }))
    )
      return;
    setBusy(request.id);
    setError(null);
    try {
      const response = await fetch(`/api/admin/access-requests/${encodeURIComponent(request.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "The request couldn't be deleted right now.");
      setRequests((current) => (current ?? []).filter((item) => item.id !== request.id));
      if (sent?.request.id === request.id) setSent(null);
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "The request couldn't be deleted right now.");
    } finally {
      setBusy(null);
    }
  }

  async function copyLink() {
    if (!sent) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/login#invite=${sent.code}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const waiting = requests?.filter((request) => request.status === "pending").length ?? 0;
  return (
    <div className="space-y-6">
      <Section
        title="Access requests"
        description={`From the public Request access page. Waiting ones come first; every request is deleted ${ACCESS_REQUEST_RETENTION_DAYS} days after it was sent.`}
      >
        {sent ? (
          <div className="mb-5 rounded-lg border border-hairline bg-subtle px-4 py-4" role="status">
            <p className="text-sm font-medium text-ink">Invite code for {sent.request.email}</p>
            <p className="mt-2 select-all break-all font-mono text-lg tracking-wider text-ink">{sent.code}</p>
            <p className="mt-1.5 text-[13px] leading-5 text-body">
              It works once, for that address, for {ACCESS_REQUEST_INVITE_DAYS} days. Send it now: it can&apos;t be shown again.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <a href={inviteEmailHref(sent.request, sent.code, window.location.origin)} className={buttonClass("primary", "sm")}>
                <EmailIcon className="h-4 w-4" />
                Write the email
              </a>
              <button type="button" onClick={() => void copyLink()} className={buttonClass("secondary", "sm")}>
                <CopyIcon className="h-4 w-4" />
                {copied ? "Copied" : "Copy invite link"}
              </button>
              <button type="button" onClick={() => setSent(null)} className={buttonClass("ghost", "sm")}>
                Done
              </button>
            </div>
          </div>
        ) : null}
        {error ? (
          <p className="mb-4 text-[13px] text-red-700 dark:text-red-300" role="alert">
            {error}
          </p>
        ) : null}
        {requests === null && !error ? (
          <div className="space-y-2" role="status" aria-label="Loading access requests">
            <span className="skeleton block h-20 w-full rounded-lg" />
            <span className="skeleton block h-20 w-full rounded-lg" />
          </div>
        ) : null}
        {requests && requests.length === 0 ? <p className="text-sm text-body">No requests yet.</p> : null}
        {requests && requests.length > 0 ? (
          <>
            <p className="mb-3 flex flex-wrap gap-x-3 text-[13px] text-mute">
              <span>{waiting} waiting</span>
              <span>{requests.length} in all</span>
            </p>
            <ul className="divide-y divide-hairline">
              {requests.map((request) => {
                const status = REQUEST_STATUS[request.status];
                return (
                  <li key={request.id} className="py-4 first:pt-0">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                          <span className="break-words">{request.name}</span>
                          <span className={chipClass(status.tone)}>{status.label}</span>
                        </p>
                        <p className="mt-1 flex flex-wrap gap-x-3 break-all text-[13px] leading-5 text-body">
                          <span>{request.email}</span>
                          <span>{request.affiliation}</span>
                        </p>
                        <p className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] leading-5 text-mute">
                          <span>Sent {formatDate(request.updatedAt)}</span>
                          {request.status === "invited" && request.inviteStatus ? (
                            <span>
                              Invited {formatDate(request.reviewedAt)}, {SENT_CODE_STATUS[request.inviteStatus]}
                            </span>
                          ) : null}
                          {request.status === "declined" ? <span>Declined {formatDate(request.reviewedAt)}</span> : null}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {request.status === "pending" ? (
                          <>
                            <button
                              type="button"
                              disabled={busy === request.id}
                              onClick={() => void answer(request, "invite")}
                              className={buttonClass("primary", "sm")}
                            >
                              {busy === request.id ? "Working…" : "Invite"}
                            </button>
                            <button
                              type="button"
                              disabled={busy === request.id}
                              onClick={() => void answer(request, "decline")}
                              className={buttonClass("secondary", "sm")}
                            >
                              Decline
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          disabled={busy === request.id}
                          onClick={() => void remove(request)}
                          aria-label={`Delete the request from ${request.name}`}
                          className={buttonClass("ghost", "sm")}
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-2 whitespace-pre-line break-words rounded-lg bg-subtle px-3 py-2.5 text-[13px] leading-5 text-body">
                      {request.intendedUse}
                    </p>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </Section>
      {confirmDialog}
    </div>
  );
}

function discardQuestion(section: SectionId): string {
  const label =
    section === "profile" ? "your profile" : section === "repository" ? "this repository" : "the analysis profile";
  return `Discard your unsaved changes to ${label}?`;
}

export default function WorkspaceSettingsClient() {
  const searchParams = useSearchParams();
  const { currentProject } = useWorkspaceProfile();
  const { isAdmin } = useAuth();
  const sections = useMemo(
    () => (isAdmin ? VISIBLE_SECTIONS : VISIBLE_SECTIONS.filter((section) => section.group !== "Admin")),
    [isAdmin]
  );
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [activeSection, setActiveSection] = useState<SectionId>(() => resolveSection(searchParams.get("section")));
  // Whichever section is open reports whether it holds unsaved edits, and
  // leaving it (another section, a link, closing the tab) asks first.
  const [sectionDirty, setSectionDirty] = useState(false);

  useEffect(() => {
    setActiveSection(resolveSection(searchParams.get("section")));
  }, [searchParams]);

  useEffect(() => {
    if (!sectionDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    // The shared confirm answers later, so the link is held and followed on "Discard".
    const warnLinkNavigation = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      const href = target.href;
      const newTab = target.target === "_blank" || event.ctrlKey || event.metaKey || event.shiftKey;
      void confirm({ title: discardQuestion(activeSection), confirmLabel: "Discard", tone: "danger" }).then((leave) => {
        if (!leave) return;
        setSectionDirty(false);
        const url = new URL(href, window.location.href);
        if (newTab) window.open(url.href, "_blank", "noopener,noreferrer");
        else if (url.origin === window.location.origin) router.push(`${url.pathname}${url.search}${url.hash}`);
        else window.location.assign(url.href);
      });
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", warnLinkNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", warnLinkNavigation, true);
    };
  }, [activeSection, confirm, router, sectionDirty]);

  async function selectSection(id: SectionId) {
    if (id === activeSection) return;
    if (sectionDirty && !(await confirm({ title: discardQuestion(activeSection), confirmLabel: "Discard", tone: "danger" }))) {
      return;
    }
    setActiveSection(id);
    setSectionDirty(false);
    const params = new URLSearchParams(window.location.search);
    params.set("section", id);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }

  const groups = (["Account", "Repository", "Admin"] as const)
    .map((group) => ({
      group,
      items: sections.filter((section) => section.group === group),
    }))
    .filter(({ items }) => items.length > 0);
  const active = sections.find((section) => section.id === activeSection) ?? sections[0];

  return (
    <div className="mx-auto w-full max-w-[1500px] pb-16 pt-2 sm:pt-4">
      <div className="max-w-[1080px]">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight text-ink">Settings</h1>
        <p className="mt-2 text-[15px] leading-7 text-body">
          Your account, and the repository you have open
          {currentProject ? (
            <>
              : <span className="font-medium text-ink">{currentProject.name}</span>
            </>
          ) : null}
          .
        </p>
      </header>

      <div className="mt-8 grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-12">
        <nav aria-label="Settings sections" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          {/* A phone gets one scrolling row; a desktop gets the grouped list. */}
          <div className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 lg:hidden">
            {sections.map((section) => {
              const selected = section.id === active.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => void selectSection(section.id)}
                  aria-current={selected ? "page" : undefined}
                  className={`flex-none rounded-lg px-3.5 py-2 text-sm transition-colors duration-150 ${
                    selected ? `${selectedClass} font-medium` : "text-body hover:bg-subtle hover:text-ink"
                  }`}
                >
                  {section.label}
                </button>
              );
            })}
            {/* The guide was on the desktop list only (UI audit C18). */}
            <Link
              href="/docs/account-and-settings"
              className="flex flex-none items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm text-body transition-colors duration-150 hover:bg-subtle hover:text-ink"
            >
              <BookOpenIcon className="h-4 w-4 text-mute" />
              Settings guide
            </Link>
          </div>
          <div className="hidden space-y-6 lg:block">
            {groups.map(({ group, items }) => (
              <div key={group}>
                <p className="px-3 text-xs font-medium text-mute">
                  {group}
                  {group === "Repository" && currentProject ? (
                    <span className="mt-0.5 block truncate font-normal" title={currentProject.name}>
                      {currentProject.name}
                    </span>
                  ) : null}
                </p>
                <ul className="mt-2 space-y-0.5">
                  {items.map((section) => {
                    const selected = section.id === active.id;
                    const Icon = section.icon;
                    return (
                      <li key={section.id}>
                        <button
                          type="button"
                          onClick={() => void selectSection(section.id)}
                          aria-current={selected ? "page" : undefined}
                          className={menuItemClass(selected, selected ? "font-medium" : "")}
                        >
                          <Icon className={`h-4 w-4 flex-none ${selected ? "text-ink" : "text-mute"}`} />
                          {section.label}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            <Link
              href="/docs/account-and-settings"
              className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-body transition-colors hover:bg-subtle/70 hover:text-ink"
            >
              <BookOpenIcon className="h-4 w-4 text-mute" />
              Settings guide
            </Link>
          </div>
        </nav>

        <div key={active.id} className="min-w-0 motion-safe:animate-rise-in">
          <p className="mb-4 text-[13px] text-mute lg:hidden">{active.description}</p>
          {active.id === "profile" ? <ProfileSection onDirtyChange={setSectionDirty} /> : null}
          {active.id === "security" ? <SecuritySection /> : null}
          {active.id === "appearance" ? <AppearanceSection /> : null}
          {active.id === "repository" ? <RepositorySection onDirtyChange={setSectionDirty} /> : null}
          {active.id === "analysis" && PROJECT_ANALYSIS_PROFILES_ENABLED ? (
            <AnalysisSection onDirtyChange={setSectionDirty} />
          ) : null}
          {active.id === "invites" && isAdmin ? <InviteCodesSection /> : null}
          {active.id === "requests" && isAdmin ? <AccessRequestsSection /> : null}
        </div>
      </div>
      </div>
      {confirmDialog}
    </div>
  );
}
