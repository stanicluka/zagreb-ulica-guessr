import {
  initMap,
  setStreetClickHandler,
  setHoverNamesEnabled,
  setStreetState,
  resetHighlights,
  resetAllStreetStates,
  flashStreet,
  revealStreet,
  fitCityView,
} from "./map.js";
import { shuffle, formatTime, percent, sleep } from "./utils.js";

const elements = {
  progressCount: document.getElementById("progress-count"),
  progressPercent: document.getElementById("progress-percent"),
  promptName: document.getElementById("prompt-name"),
  timer: document.getElementById("timer"),
  skipBtn: document.getElementById("skip-btn"),
  revealBtn: document.getElementById("reveal-btn"),
  exitBtn: document.getElementById("exit-btn"),
  feedback: document.getElementById("feedback"),
  quizScreen: document.getElementById("quiz-screen"),
  endScreen: document.getElementById("end-screen"),
  endStats: document.getElementById("end-stats"),
  missedList: document.getElementById("missed-list"),
  retryBtn: document.getElementById("retry-btn"),
  homeBtn: document.getElementById("home-btn"),
};

let streets = [];
let queue = [];
let currentStreet = null;
let answered = 0;
let correct = 0;
let skipped = 0;
let missed = [];
let acceptingAnswers = true;
let revealed = false;
let timerSeconds = 0;
let timerHandle = null;

function updateHeader() {
  const total = streets.length;
  elements.progressCount.textContent = `${correct} / ${total}`;
  elements.progressPercent.textContent = `${percent(correct, total)}%`;
}

function updatePrompt() {
  elements.promptName.textContent = currentStreet?.name || "—";
}

function startTimer() {
  timerSeconds = 0;
  elements.timer.textContent = formatTime(timerSeconds);
  timerHandle = window.setInterval(() => {
    timerSeconds += 1;
    elements.timer.textContent = formatTime(timerSeconds);
  }, 1000);
}

function stopTimer() {
  if (timerHandle) {
    window.clearInterval(timerHandle);
    timerHandle = null;
  }
}

function setFeedback(message, type = "") {
  elements.feedback.textContent = message;
  elements.feedback.className = type ? `feedback ${type}` : "feedback";
}

function pickNextStreet() {
  if (!queue.length) {
    return null;
  }
  return queue.shift();
}

async function advanceToNextStreet() {
  resetHighlights();
  revealed = false;
  acceptingAnswers = true;
  setFeedback("");
  elements.revealBtn.disabled = false;
  elements.skipBtn.disabled = false;

  currentStreet = pickNextStreet();
  if (!currentStreet) {
    await finishQuiz();
    return;
  }

  updatePrompt();
  updateHeader();
}

async function handleCorrect() {
  acceptingAnswers = false;
  correct += 1;
  answered += 1;
  setStreetState(currentStreet.street_id, "completed");
  setFeedback("Correct!", "correct");
  updateHeader();
  elements.revealBtn.disabled = true;
  elements.skipBtn.disabled = true;
  await sleep(900);
  await advanceToNextStreet();
}

async function handleWrong(clickedStreet) {
  acceptingAnswers = false;
  answered += 1;
  setFeedback(`Wrong. That was ${clickedStreet.name}.`, "wrong");
  elements.revealBtn.disabled = false;
  elements.skipBtn.disabled = false;
  await flashStreet(clickedStreet.street_id, "wrong");
  if (!missed.some((street) => street.street_id === currentStreet.street_id)) {
    missed.push(currentStreet);
  }
}

async function handleStreetClick(street) {
  if (!acceptingAnswers || !currentStreet || revealed) {
    return;
  }

  if (street.street_id === currentStreet.street_id) {
    await handleCorrect();
    return;
  }

  await handleWrong(street);
}

async function handleReveal() {
  if (!currentStreet || revealed) {
    return;
  }

  revealed = true;
  acceptingAnswers = false;
  skipped += 1;
  answered += 1;
  if (!missed.some((street) => street.street_id === currentStreet.street_id)) {
    missed.push(currentStreet);
  }
  revealStreet(currentStreet.street_id);
  setFeedback(`Revealed: ${currentStreet.name}`, "reveal");
  elements.revealBtn.disabled = true;
  elements.skipBtn.disabled = true;
  await sleep(1400);
  await advanceToNextStreet();
}

async function handleSkip() {
  if (!currentStreet || revealed) {
    return;
  }
  await handleReveal();
}

function renderMissedList() {
  elements.missedList.innerHTML = "";
  if (!missed.length) {
    const item = document.createElement("li");
    item.textContent = "No missed streets. Perfect run.";
    elements.missedList.appendChild(item);
    return;
  }

  missed.forEach((street) => {
    const item = document.createElement("li");
    item.textContent = street.name;
    elements.missedList.appendChild(item);
  });
}

async function finishQuiz() {
  stopTimer();
  acceptingAnswers = false;
  elements.quizScreen.classList.add("hidden");
  elements.endScreen.classList.remove("hidden");

  const accuracy = percent(correct, streets.length);
  elements.endStats.innerHTML = `
    <p><strong>Time:</strong> ${formatTime(timerSeconds)}</p>
    <p><strong>Correct:</strong> ${correct} / ${streets.length}</p>
    <p><strong>Skipped/Revealed:</strong> ${skipped}</p>
    <p><strong>Accuracy:</strong> ${accuracy}%</p>
  `;
  renderMissedList();
}

function restartWithMissedOnly() {
  if (!missed.length) {
    restartQuiz(streets);
    return;
  }
  restartQuiz(missed);
}

function restartQuiz(nextStreets) {
  streets = [...nextStreets];
  queue = shuffle(streets);
  currentStreet = null;
  answered = 0;
  correct = 0;
  skipped = 0;
  missed = [];
  revealed = false;
  acceptingAnswers = true;

  elements.endScreen.classList.add("hidden");
  elements.quizScreen.classList.remove("hidden");
  resetAllStreetStates();
  fitCityView();
  startTimer();
  advanceToNextStreet();
}

async function bootQuiz() {
  try {
    const streetProperties = await initMap("map");
    streets = streetProperties;
    queue = shuffle(streets);
    setHoverNamesEnabled(false);
    setStreetClickHandler(handleStreetClick);
    updateHeader();
    startTimer();
    await advanceToNextStreet();
  } catch (error) {
    setFeedback(error.message || "Failed to start quiz.", "wrong");
  }
}

elements.revealBtn.addEventListener("click", handleReveal);
elements.skipBtn.addEventListener("click", handleSkip);
elements.exitBtn.addEventListener("click", () => {
  window.location.href = "index.html";
});
elements.retryBtn.addEventListener("click", restartWithMissedOnly);
elements.homeBtn.addEventListener("click", () => {
  window.location.href = "index.html";
});

bootQuiz();
