// GCM Track Pro: what's free and what's Pro, in one place.
// Today everything is unlocked ("early access"). To start charging, set REQUIRED = true and have the
// App Store build call Pro.setUnlocked(true) after a successful in-app purchase.
const Pro = (() => {
  const REQUIRED = false;
  const KEY = "gcm-pro";
  const FREE = { saved: 1, daily: 1, historyDays: 7 };   // limits for free users once REQUIRED is on
  const FEATURES = [
    ["★", "Save your trains", "Keep your usual trains in one place, one tap away."],
    ["🔁", "Daily track alerts", "Set it once and get your track every day your train runs."],
    ["⏱", "Late and canceled alerts", "Find out right away if your train is running late or canceled."],
    ["📊", "Full track history", "See every track your train has used, and how often the MTA’s plan held up."],
  ];

  let unlockedFlag = false;
  try { unlockedFlag = localStorage.getItem(KEY) === "1"; } catch {}
  const unlocked = () => !REQUIRED || unlockedFlag;
  const limit = (k) => unlocked() ? Infinity : FREE[k];
  function setUnlocked(v) { unlockedFlag = !!v; try { localStorage.setItem(KEY, v ? "1" : "0"); } catch {} }

  // Show what Pro includes. `reason` explains which free limit was hit, if any.
  function show(reason = "") {
    const dlg = document.getElementById("pro");
    dlg.querySelector(".pro-reason").textContent = reason;
    dlg.querySelector(".pro-reason").hidden = !reason;
    dlg.querySelector(".pro-status").textContent = REQUIRED
      ? (unlockedFlag ? "You have Pro. Thanks for supporting GCM Track!" : "Pro is coming soon to the App Store.")
      : "Everything below is free while the app is in early access.";
    dlg.querySelector(".pro-list").innerHTML = FEATURES.map(([icon, title, text]) =>
      `<li><span class="pro-icon">${icon}</span><div><b>${title}</b><br><span class="muted">${text}</span></div></li>`).join("");
    dlg.showModal();
  }

  return { REQUIRED, FREE, unlocked, limit, setUnlocked, show };
})();
