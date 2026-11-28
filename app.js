const API_BASE_URL = "https://mmstudio-oss-pozdrav-max-5bd2.twc1.net";
const CARD_WIDTH = 1440;
const CARD_HEIGHT = 1800;
const SIGNATURE_HEIGHT = 64;
const GREETING_AREAS = {
  left: [0.08, 0.16, 0.43, 0.60],
  right: [0.49, 0.16, 0.43, 0.60],
  top: [0.12, 0.10, 0.76, 0.36],
  center: [0.12, 0.24, 0.76, 0.52]
};
const GREETING_INKS = {
  gold: ["#ffe5a8", "#241708"],
  light: ["#fff5e8", "#211324"],
  dark: ["#321934", "#fff5e7"]
};

const createModeButton = document.getElementById("createMode");
const readyModeButton = document.getElementById("readyMode");
const form = document.getElementById("cardForm");
const formFields = document.getElementById("formFields");
const occasionInput = document.getElementById("occasion");
const nameInput = document.getElementById("name");
const detailsInput = document.getElementById("details");
const variantCountInput = document.getElementById("variantCount");
const creationFields = document.getElementById("creationFields");
const generateButton = document.getElementById("generateButton");
const retryCatalogButton = document.getElementById("retryCatalog");
const statusMessage = document.getElementById("statusMessage");
const resultsSection = document.getElementById("resultsSection");
const resultsTitle = document.getElementById("resultsTitle");
const resultsStatus = document.getElementById("resultsStatus");
const resultsGrid = document.getElementById("resultsGrid");
const variantTemplate = document.getElementById("variantTemplate");
const readyModal = document.getElementById("readyModal");
const readyModalCanvas = document.getElementById("readyModalCanvas");
const readyModalDownload = document.getElementById("readyModalDownload");
const readyModalSend = document.getElementById("readyModalSend");
const readyModalStatus = document.getElementById("readyModalStatus");

let mode = "create";
let activeRequest;
let readyFileName = "";

function setStatus(message, isError = false, element = statusMessage) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function getMaxInitData() {
  const initData = window.WebApp?.initData;
  return typeof initData === "string" ? initData : "";
}

async function callApi(path, payload, signal) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData: getMaxInitData(), ...payload }),
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Не удалось связаться с сервером. Попробуйте ещё раз.");
  }
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.error || "Сервис временно недоступен. Попробуйте ещё раз.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function loadImage(source) {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

function fitGreetingText(ctx, text, fontFamily, fontStyle, width, height, maxSize) {
  let fitted;
  const words = text.split(" ");
  for (let size = Math.floor(maxSize); size >= 10; size = Math.floor(size * 0.9)) {
    const font = `${fontStyle} ${size}px ${fontFamily}`;
    const leading = Math.ceil(size * 1.24);
    ctx.font = font;
    const lines = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > width) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
    fitted = { font, lines, leading, height: lines.length * leading };
    if (fitted.height <= height && lines.every(content => ctx.measureText(content).width <= width)) break;
  }
  return fitted;
}

function drawGreeting(ctx, { headline, wish, placement, ink }, { x, y, width, height }) {
  const [left, top, fractionWidth, fractionHeight] = GREETING_AREAS[placement];
  const textWidth = width * fractionWidth;
  const textHeight = height * fractionHeight;
  const centerX = x + width * left + textWidth / 2;
  const title = fitGreetingText(ctx, headline, '"Marck Script", Georgia, serif', "normal",
    textWidth, textHeight * 0.55, Math.min(116, textWidth * 0.22));
  const message = fitGreetingText(ctx, wish, "Georgia, serif", "italic",
    textWidth, textHeight * 0.40, Math.min(52, textWidth * 0.092));
  const gap = Math.min(26, textHeight * 0.04);
  let lineTop = y + height * top + (textHeight - title.height - message.height - gap) / 2;

  const [color, shadow] = GREETING_INKS[ink];
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  ctx.shadowColor = shadow;
  ctx.shadowBlur = 7;
  for (const block of [title, message]) {
    ctx.font = block.font;
    for (const line of block.lines) {
      ctx.fillText(line, centerX, lineTop + block.leading / 2, textWidth);
      lineTop += block.leading;
    }
    lineTop += gap;
  }
}

function drawPostcard(canvas, image, generated, greeting) {
  const ctx = canvas.getContext("2d", { alpha: false });
  const imageAreaHeight = canvas.height - (generated ? SIGNATURE_HEIGHT : 0);
  const scale = Math.min(canvas.width / image.naturalWidth, imageAreaHeight / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const x = (canvas.width - width) / 2;
  const y = (imageAreaHeight - height) / 2;
  ctx.fillStyle = "#f7f4ef";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, x, y, width, height);

  if (greeting) {
    ctx.save();
    drawGreeting(ctx, greeting, { x, y, width, height });
    ctx.restore();
  }

  if (generated) {
    ctx.save();
    ctx.font = "500 25px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#514840";
    ctx.fillText("создано в Поздравь", canvas.width / 2, imageAreaHeight + SIGNATURE_HEIGHT / 2);
    ctx.restore();
  }
}

function fileName(occasion, index) {
  return `pozdrav-${occasion}-${index + 1}.png`;
}

function downloadCard(canvas, name, status) {
  const link = document.createElement("a");
  link.download = name;
  link.href = canvas.toDataURL("image/png");
  link.click();
  setStatus("PNG готов к сохранению.", false, status);
}

async function sendCard(canvas, button, status) {
  button.disabled = true;
  setStatus("Готовим открытку к отправке…", false, status);
  try {
    if (!getMaxInitData() || typeof window.WebApp?.shareMaxContent !== "function") {
      throw new Error("Откройте мини-приложение в MAX, чтобы отправить открытку.");
    }
    const result = await callApi("/api/send-card", {
      imageData: canvas.toDataURL("image/png"),
      caption: "🎁 Открытка из «Поздравь»"
    });

    if (!result.mid) throw new Error("Не удалось подготовить открытку к отправке.");
    window.WebApp.shareMaxContent({ mid: result.mid, chatType: "DIALOG" });
    setStatus("Выберите чат в MAX.", false, status);
  } catch (error) {
    setStatus(error.message || "Не удалось отправить открытку.", true, status);
  } finally {
    button.disabled = false;
  }
}

function createGeneratedCard(image, occasion, index, greeting) {
  const card = document.importNode(variantTemplate.content.firstElementChild, true);
  const canvas = card.querySelector("canvas");
  const status = card.querySelector(".js-card-status");
  const download = card.querySelector(".js-download");
  const send = card.querySelector(".js-send");
  canvas.setAttribute("aria-label", greeting ? `${greeting.headline} ${greeting.wish}` : `Открытка ${index + 1}`);
  drawPostcard(canvas, image, true, greeting);

  download.addEventListener("click", () => downloadCard(canvas, fileName(occasion, index), status));
  send.addEventListener("click", () => sendCard(canvas, send, status));
  return card;
}

function createReadyCard(image, occasion, index) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ready-catalog-thumb";
  button.setAttribute("aria-label", `Открыть готовую открытку ${index + 1}`);

  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH / 4;
  canvas.height = CARD_HEIGHT / 4;
  canvas.setAttribute("aria-hidden", "true");
  drawPostcard(canvas, image, false);
  button.append(canvas);

  button.addEventListener("click", () => {
    drawPostcard(readyModalCanvas, image, false);
    readyFileName = fileName(occasion, index);
    setStatus("", false, readyModalStatus);
    readyModal.showModal();
  });
  return button;
}

function clearResults() {
  resultsSection.hidden = true;
  setStatus("", false, resultsStatus);
  resultsGrid.replaceChildren();
}

async function loadCards() {
  activeRequest?.abort();
  const ready = mode === "ready";
  const occasion = occasionInput.value;
  const count = Number(variantCountInput.value);
  const payload = ready ? { occasion, variantCount: 18 } : {
    occasion,
    recipientName: nameInput.value.trim(),
    details: detailsInput.value.trim(),
    variantCount: count,
    typeset: true
  };

  const controller = new AbortController();
  activeRequest = controller;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ready ? 45000 : 120000);

  clearResults();
  retryCatalogButton.hidden = true;
  formFields.disabled = !ready;
  generateButton.textContent = ready ? "СОЗДАТЬ" : "Создаём открытки…";
  setStatus(ready ? "Загружаем готовые открытки…" : "Создаём иллюстрации и подбираем поздравления. Это может занять пару минут.");

  try {
    const path = ready ? "/api/ready-card-variants" : "/api/generate-postcards";
    const { images } = await callApi(path, payload, controller.signal);
    if (!Array.isArray(images) || !images.length) throw new Error("Сервис пока не вернул открытки.");

    const decoded = await Promise.allSettled(images.map(async ({ imageData, greeting }) => ({
      image: await loadImage(imageData), greeting
    })));
    if (images.some(({ greeting }) => greeting)) {
      await document.fonts?.load('400 100px "Marck Script"', "С днём рождения! 8 Марта").catch(() => {});
    }
    if (controller.signal.aborted) throw new Error("Загрузка прервана.");
    const cards = decoded.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    if (!cards.length) throw new Error("Не удалось открыть изображения. Попробуйте ещё раз.");

    const createCard = ready ? createReadyCard : createGeneratedCard;
    resultsGrid.classList.toggle("ready-catalog", ready);
    resultsGrid.append(...cards.map(({ image, greeting }, index) => createCard(image, occasion, index, greeting)));
    resultsTitle.textContent = ready ? "Готовые открытки" : "Ваши открытки";
    resultsSection.hidden = false;
    if (!ready && cards.length < count) {
      setStatus(`Удалось создать ${cards.length} из ${count} открыток.`, false, resultsStatus);
    }
    if (!ready) resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
    setStatus("");
  } catch (error) {
    if (activeRequest !== controller) return;
    if (ready && error.status === 404) {
      setStatus("Для этого повода пока нет готовых открыток.");
    } else {
      retryCatalogButton.hidden = !ready;
      const message = timedOut
        ? "Прошло слишком много времени. Попробуйте ещё раз."
        : error.message;
      setStatus(message || "Не удалось загрузить открытки. Попробуйте ещё раз.", true);
    }
  } finally {
    clearTimeout(timeout);
    if (activeRequest === controller) {
      activeRequest = null;
      formFields.disabled = false;
      generateButton.textContent = "СОЗДАТЬ";
    }
  }
}

function changeMode(nextMode) {
  if (nextMode === mode) return;
  activeRequest?.abort();
  activeRequest = null;
  mode = nextMode;

  const ready = mode === "ready";
  createModeButton.setAttribute("aria-pressed", String(!ready));
  readyModeButton.setAttribute("aria-pressed", String(ready));
  creationFields.hidden = ready;
  formFields.disabled = false;
  generateButton.textContent = "СОЗДАТЬ";
  retryCatalogButton.hidden = true;
  clearResults();
  setStatus("");
  if (ready) loadCards();
}

createModeButton.addEventListener("click", () => changeMode("create"));
readyModeButton.addEventListener("click", () => changeMode("ready"));
occasionInput.addEventListener("change", () => {
  if (mode === "ready") loadCards();
});
retryCatalogButton.addEventListener("click", loadCards);
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (mode === "create" && !activeRequest) loadCards();
});

document.getElementById("readyModalClose").addEventListener("click", () => readyModal.close());
readyModal.addEventListener("click", (event) => {
  if (event.target === readyModal) {
    const box = readyModal.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) readyModal.close();
  }
});
readyModalDownload.addEventListener("click", () => downloadCard(readyModalCanvas, readyFileName, readyModalStatus));
readyModalSend.addEventListener("click", () => sendCard(readyModalCanvas, readyModalSend, readyModalStatus));

try {
  window.WebApp?.ready?.();
} catch (error) {
  console.warn("MAX Bridge пока недоступен:", error);
}
