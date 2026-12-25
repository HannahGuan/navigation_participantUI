"use strict";
const params = new URLSearchParams(location.search);
const keys = ["PROLIFIC_PID", "STUDY_ID", "SESSION_ID"];
const preview = !keys.some(key => params.has(key));
let storageKey;

function message(title, body) {
  const card = h('<div class="card narrow"><h1></h1><p role="status"></p></div>');
  card.querySelector("h1").textContent = title;
  card.querySelector("p").textContent = body;
  app.replaceChildren(card);
  return card;
}

function saveProgress() {
  if (preview) return true;
  try {
    localStorage.setItem(storageKey, JSON.stringify(S));
    return true;
  } catch {
    message("Unable to save progress", "Allow browser storage and reload this page.");
    return false;
  }
}

async function boot() {
  try {
    if (preview) {
      $(".brand").textContent += " · Preview";
      const cell = params.get("condition") ?? "0";
      if (!/^([0-9]|1[01])$/.test(cell)) throw Error();
      return await start(Number(cell));
    }
    if (offlineCells || !CONFIG.enabled || !CONFIG.experimentId.trim() ||
        !CONFIG.consent.trim() || !/^[a-zA-Z0-9]+$/.test(CONFIG.completionCode)) {
      return message("Study closed", "This study is not accepting responses.");
    }
    if (keys.some(k => params.getAll(k).length !== 1 || !/^[\w-]+$/.test(params.get(k))) ||
        params.get("STUDY_ID") !== CONFIG.studyId || params.has("condition") || params.has("preview")) {
      return message("Invalid link", "Open this study from Prolific.");
    }
    storageKey = ["speaker-v2", CONFIG.experimentId, CONFIG.studyId, params.get("PROLIFIC_PID")].join(":");
    await navigator.locks.request(storageKey, {ifAvailable:true}, async lock => {
      if (!lock) return message("Already open", "Continue in the original tab.");
      message("Opening study…", "Please keep this tab open.");
      S = JSON.parse(localStorage.getItem(storageKey));
      if (S && S.session_id !== params.get("SESSION_ID")) {
        return message("Different session", "Please contact the researcher through Prolific.");
      }
      if (S?.received) return complete();
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.onload = resolve;
        script.onerror = reject;
        script.src = "../vendor/datapipe-client-0.2.0.js";
        document.head.append(script);
      });
      if (!S) {
        localStorage.setItem(storageKey, "null");
        const index = await DataPipe.getCondition({experiment_id:CONFIG.experimentId});
        await start(index);
      } else {
        await start(S.condition);
      }
      // Keep the exclusive lock until the participant leaves the page.
      await new Promise(() => {});
    });
  } catch {
    message("Study could not load", "Check your connection and browser storage, then reload. If the problem continues, contact the researcher.");
  }
}

async function start(index) {
  if (!Number.isInteger(index) || index < 0 || index >= 12) throw Error();
  S ??= {
    protocol:"speaker_v2", condition:index, history:"C1", fov:DATA.fov,
    participant_id:params.get("PROLIFIC_PID"), study_id:params.get("STUDY_ID"),
    session_id:params.get("SESSION_ID"), i:0, t0:Date.now(),
    quizTries:0, beliefs:[], choose:{}, log:[],
  };
  if (!saveProgress()) return;
  trips = offlineCells ? offlineCells[index] : await fetch("./trips-" + index + ".json").then(r => {
    if (!r.ok) throw Error();
    return r.json();
  });
  if (trips.length !== 6) throw Error();
  // Flip the two single-ability profiles. Each ability level sees both orders.
  if ([1,2].includes(index % 4)) {
    for (const item of DATA.choose) {
      [item.A, item.B] = [item.B, item.A];
      item.slots.reverse();
    }
  }
  go(S.i);
}

function complete() {
  progress(3);
  const card = message("Thank you", "Your responses were received. Return to Prolific to complete your submission.");
  const button = h('<button class="btn">Return to Prolific</button>');
  button.onclick = () => location.assign("https://app.prolific.com/submissions/complete?cc=" + CONFIG.completionCode);
  card.append(button);
}

async function done() {
  progress(3);
  if (preview) return message("Preview complete", "No responses were uploaded.");
  if (S.beliefs.length !== 6 || !DATA.choose.every(item => S.choose[item.id]) || !S.consentedAt) {
    return message("Incomplete session", "Please contact the researcher through Prolific.");
  }
  S.elapsed_ms ??= Date.now() - S.t0;
  S.fileId ??= crypto.randomUUID();
  if (!saveProgress()) return;
  message("Saving responses…", "Please keep this tab open.");
  try {
    // An identical retry can encounter an existing file after a lost response.
    const data = JSON.stringify([S]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
    const result = await DataPipe.saveData({
      experiment_id:CONFIG.experimentId, filename:"speaker-" + S.fileId + "-" + hash + ".json",
      data,
    });
    const duplicate = ["FILE_EXISTS","OSF_FILE_EXISTS"].includes(result.body?.error);
    if (!duplicate && (!result.ok || ![201,202].includes(result.status))) throw Error();
    S = {session_id:S.session_id, received:true};
    if (saveProgress()) complete();
  } catch {
    const card = message("Upload not confirmed", "Your responses are saved in this browser. Check your connection and retry. If this continues, contact the researcher.");
    const retry = h('<button class="btn">Retry upload</button>');
    retry.onclick = done;
    card.append(retry);
  }
}
