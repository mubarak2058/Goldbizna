import { auth } from "./firebase.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-functions.js";

const presenceFunctions = getFunctions(undefined, "us-central1");
let presenceTimer = 0;
let presenceSessionId = "";
let presencePage = "";
function stopPresence() {
  if (presenceTimer) window.clearInterval(presenceTimer);
  presenceTimer = 0;
  if (presenceSessionId) {
    httpsCallable(presenceFunctions, "endStaffPresence")({ sessionId: presenceSessionId }).catch(() => {});
  }
  presenceSessionId = "";
}
function startPresence(user) {
  stopPresence();
  if (!user) return;
  presenceSessionId = (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID().replaceAll("-", "")
    : "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 18);
  presencePage = (location.pathname.split("/").pop() || "index.html").replace(/\\.html$/i, "").replace(/[-_]/g, " ");
  const send = () => {
    if (!auth.currentUser || auth.currentUser.uid !== user.uid) return;
    httpsCallable(presenceFunctions, "updateStaffPresence")({
      sessionId: presenceSessionId,
      page: presencePage.slice(0, 60),
      device: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? "Mobile" : "Computer"
    }).catch(error => console.warn("Staff presence heartbeat failed:", error.code || error.message));
  };
  send();
  presenceTimer = window.setInterval(send, 30000);
  document.addEventListener("visibilitychange", send);
  window.addEventListener("pagehide", stopPresence, { once: true });
}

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
    stopPresence();
    clearIdleTimer();
    activeUid = "";
    if (!isLogin) redirectToLogin();
    else document.documentElement.classList.add("mt-auth-ready");
    return;
  }

  if (!isLogin) startPresence(user);

  if (isLogin) {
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
