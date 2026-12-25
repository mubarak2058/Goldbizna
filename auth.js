import { auth } from "./firebase.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

/*
 * MABROUK TRADER'S access controller
 * - Firebase auth state is the source of truth.
 * - Do not call user.reload() on every page: onAuthStateChanged already
 *   provides the persisted, signed-in state and Firebase refreshes tokens.
 * - Sign out after 30 minutes with no user activity.
 */
const IDLE_LIMIT_MS = 30 * 60 * 1000;
const ACTIVITY_PREFIX = "mt_auth_last_activity_v1:";
const EXPIRED_FLAG = "mt_session_expired_v1";
const page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
const isLogin = page === "login.html";
const loginParams = new URLSearchParams(location.search);
const isInvitationLogin = isLogin && loginParams.get("acceptInvite") === "1" && !!loginParams.get("companyId");

let activeUid = "";
let lastActivityAt = 0;
let lastStorageWriteAt = 0;
let idleTimer = 0;
let expiring = false;

function activityKey(uid) {
  return ACTIVITY_PREFIX + uid;
}
function readActivity(uid) {
  try {
    const value = Number(localStorage.getItem(activityKey(uid)));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch (_) {
    return 0;
  }
}
function writeActivity(uid, value) {
  try {
    localStorage.setItem(activityKey(uid), String(value));
  } catch (error) {
    console.warn("Session activity could not be stored on this device:", error);
  }
}
function clearIdleTimer() {
  if (idleTimer) window.clearTimeout(idleTimer);
  idleTimer = 0;
}
function redirectToLogin() {
  const expired = (() => {
    try { return sessionStorage.getItem(EXPIRED_FLAG) === "1"; }
    catch (_) { return false; }
  })();
  location.replace(expired ? "./login.html?reason=idle" : "./login.html");
}
function expireSession() {
  if (expiring) return;
  expiring = true;
  clearIdleTimer();
  try { sessionStorage.setItem(EXPIRED_FLAG, "1"); } catch (_) {}
  signOut(auth).catch(error => {
    console.error("Automatic sign-out failed:", error);
  }).finally(() => {
    location.replace("./login.html?reason=idle");
  });
}
function scheduleIdleCheck() {
  clearIdleTimer();
  if (!activeUid || expiring) return;
  const remaining = Math.max(0, lastActivityAt + IDLE_LIMIT_MS - Date.now());
  idleTimer = window.setTimeout(() => {
    if (Date.now() - lastActivityAt >= IDLE_LIMIT_MS) {
      expireSession();
    } else {
      scheduleIdleCheck();
    }
  }, Math.min(remaining + 50, 2147483000));
}
function recordActivity() {
  if (!activeUid || expiring || !auth.currentUser) return;
  const now = Date.now();
  if (now - lastActivityAt >= IDLE_LIMIT_MS) {
    expireSession();
    return;
  }
  lastActivityAt = now;
  if (now - lastStorageWriteAt >= 5000) {
    writeActivity(activeUid, now);
    lastStorageWriteAt = now;
  }
  scheduleIdleCheck();
}
function startIdleProtection(uid) {
  activeUid = uid;
  const saved = readActivity(uid);
  lastActivityAt = saved || Date.now();
  if (Date.now() - lastActivityAt >= IDLE_LIMIT_MS) {
    expireSession();
    return false;
  }
  if (!saved) {
    writeActivity(uid, lastActivityAt);
    lastStorageWriteAt = lastActivityAt;
  }
  ["pointerdown", "keydown", "touchstart", "scroll"].forEach(type => {
    document.addEventListener(type, recordActivity, { passive: true, capture: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (Date.now() - lastActivityAt >= IDLE_LIMIT_MS) expireSession();
      else scheduleIdleCheck();
    }
  });
  window.addEventListener("storage", event => {
    if (event.key !== activityKey(uid) || !event.newValue) return;
    const sharedActivity = Number(event.newValue);
    if (Number.isFinite(sharedActivity) && sharedActivity > lastActivityAt) {
      lastActivityAt = sharedActivity;
      scheduleIdleCheck();
    }
  });
  scheduleIdleCheck();
  return true;
}

onAuthStateChanged(auth, user => {
  if (!user) {
    clearIdleTimer();
    activeUid = "";
    if (!isLogin) redirectToLogin();
    else document.documentElement.classList.add("mt-auth-ready");
    return;
  }

  if (isLogin) {
    if (isInvitationLogin) {
      // Keep the invitation context on the login page so the invited user can accept it.
      document.documentElement.classList.add("mt-auth-ready");
      return;
    }
    let freshSignIn = false;
    try {
      freshSignIn = sessionStorage.getItem("mt_signin_in_progress_v1") === "1";
      if (freshSignIn) sessionStorage.removeItem("mt_signin_in_progress_v1");
    } catch (_) {}
    if (freshSignIn) {
      const now = Date.now();
      writeActivity(user.uid, now);
      location.replace("./index.html");
      return;
    }
    const saved = readActivity(user.uid);
    const last = saved || Date.now();
    if (Date.now() - last >= IDLE_LIMIT_MS) {
      expireSession();
      return;
    }
    if (!saved) writeActivity(user.uid, last);
    location.replace("./index.html");
    return;
  }

  if (!startIdleProtection(user.uid)) return;
  document.documentElement.classList.add("mt-auth-ready");
  document.dispatchEvent(new CustomEvent("mabrouk-auth-ready", {
    detail: { uid: user.uid, sessionIdleLimitMinutes: 30 }
  }));
});

document.addEventListener("click", async event => {
  const link = event.target.closest("[data-logout]");
  if (!link) return;
  event.preventDefault();
  clearIdleTimer();
  try {
    await signOut(auth);
  } catch (error) {
    console.error("Sign-out failed:", error);
  } finally {
    location.replace("./login.html");
  }
});
