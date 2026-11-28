const API_BASE_URL = "https://mmstudio-oss-pozdrav-max-5bd2.twc1.net";
const CARD_WIDTH = 1440;
const CARD_HEIGHT = 1800;
const SIGNATURE_HEIGHT = 64;
const PHOTO_MAX_BYTES = 15 * 1024 * 1024;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const createModeButton = document.getElementById("createMode");
const readyModeButton = document.getElementById("readyMode");
const form = document.getElementById("cardForm");
const formFields = document.getElementById("formFields");
const occasionInput = document.getElementById("occasion");
const nameInput = document.getElementById("name");
const detailsInput = document.getElementById("details");
const photoInput = document.getElementById("photo");
const photoPreview = document.getElementById("photoPreview");
const photoThumbnail = document.getElementById("photoThumbnail");
const photoRemove = document.getElementById("photoRemove");
const photoMessage = document.getElementById("photoMessage");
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
let selectedPhoto;
let photoSelection = 0;
let photoLoading = false;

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

function discardSelectedPhoto() {
  if (selectedPhoto) URL.revokeObjectURL(selectedPhoto.url);
  selectedPhoto = null;
  photoThumbnail.removeAttribute("src");
  photoPreview.hidden = true;
}

async function choosePhoto() {
  const selection = ++photoSelection;
  const file = photoInput.files[0];
  discardSelectedPhoto();
  photoLoading = false;
  setStatus("", false, photoMessage);
  if (!file) return;

  const supported = PHOTO_TYPES.has(file.type) || (!file.type && /\.(?:jpe?g|png|webp)$/iu.test(file.name));
  if (!supported || file.size > PHOTO_MAX_BYTES) {
    photoInput.value = "";
    setStatus("Выберите JPG, PNG или WebP размером до 15 МБ.", true, photoMessage);
    return;
  }

  photoLoading = true;
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    if (selection !== photoSelection) return;
    selectedPhoto = { url, image };
    photoThumbnail.src = url;
    photoPreview.hidden = false;
    setStatus("", false, photoMessage);
  } catch (error) {
    if (selection === photoSelection) {
      photoInput.value = "";
      setStatus("Не удалось открыть фото. Выберите другой файл.", true, photoMessage);
    }
  } finally {
    if (selectedPhoto?.url !== url) URL.revokeObjectURL(url);
    if (selection === photoSelection) photoLoading = false;
  }
}

function containedRect(image, x, y, width, height) {
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
  const imageWidth = image.naturalWidth * scale;
  const imageHeight = image.naturalHeight * scale;
  return [x + (width - imageWidth) / 2, y + (height - imageHeight) / 2, imageWidth, imageHeight];
}

function panelMatte(image, photoOnTop) {
  const sample = document.createElement("canvas");
  sample.width = 1;
  sample.height = 1;
  const ctx = sample.getContext("2d");
  const band = Math.max(1, Math.floor(image.naturalHeight / 12));
  const edge = photoOnTop ? 0 : image.naturalHeight - band;
  ctx.drawImage(image, 0, edge, image.naturalWidth, band, 0, 0, 1, 1);
  const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${red}, ${green}, ${blue})`;
}

function drawPhotoComposition(ctx, panel, photo, width, height, position) {
  const photoOnTop = position === "top";
  const panelHeight = Math.round(height * 0.46);
  const photoHeight = height - panelHeight;
  const panelY = photoOnTop ? photoHeight : 0;
  const photoY = photoOnTop ? 0 : panelHeight;
  const padding = 36;

  ctx.fillStyle = panelMatte(panel, photoOnTop);
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(panel, ...containedRect(panel, 0, panelY, width, panelHeight));

  const [x, y, photoWidth, photoHeightFitted] = containedRect(
    photo, padding, photoY + padding, width - padding * 2, photoHeight - padding * 2
  );
  const border = 10;
  ctx.save();
  ctx.shadowColor = "#21162155";
  ctx.shadowBlur = 28;
  ctx.fillStyle = "#fff5e7";
  ctx.fillRect(x - border, y - border, photoWidth + border * 2, photoHeightFitted + border * 2);
  ctx.restore();
  ctx.drawImage(photo, x, y, photoWidth, photoHeightFitted);
}

function drawPostcard(canvas, image, generated, photo, photoPosition) {
  const ctx = canvas.getContext("2d", { alpha: false });
  const imageAreaHeight = canvas.height - (generated ? SIGNATURE_HEIGHT : 0);
  ctx.fillStyle = "#f7f4ef";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (photo) {
    drawPhotoComposition(ctx, image, photo, canvas.width, imageAreaHeight, photoPosition);
  } else {
    ctx.drawImage(image, ...containedRect(image, 0, 0, canvas.width, imageAreaHeight));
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

function createGeneratedCard(image, occasion, index, photo, photoPosition) {
  const card = document.importNode(variantTemplate.content.firstElementChild, true);
  const canvas = card.querySelector("canvas");
  const status = card.querySelector(".js-card-status");
  const download = card.querySelector(".js-download");
  const send = card.querySelector(".js-send");
  canvas.setAttribute("aria-label", photo ? `Открытка с фото ${index + 1}` : `Открытка ${index + 1}`);
  drawPostcard(canvas, image, true, photo, photoPosition);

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
  const photo = ready ? null : selectedPhoto?.image;
  const payload = ready ? { occasion, variantCount: 18 } : {
    occasion,
    recipientName: nameInput.value.trim(),
    details: detailsInput.value.trim(),
    variantCount: count,
    photoCard: Boolean(photo)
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
  setStatus(ready ? "Загружаем готовые открытки…" : "Яндекс рисует открытки и надписи. Это может занять пару минут.");

  try {
    const path = ready ? "/api/ready-card-variants" : "/api/generate-postcards";
    const { images } = await callApi(path, payload, controller.signal);
    if (!Array.isArray(images) || !images.length) throw new Error("Сервис пока не вернул открытки.");

    const validImages = photo ? images.filter(({ photoPosition }) => photoPosition === "top" || photoPosition === "bottom") : images;
    if (!validImages.length) {
      throw new Error("Режим с фото пока недоступен. Попробуйте чуть позже.");
    }
    const decoded = await Promise.allSettled(validImages.map(async ({ imageData, photoPosition }) => ({
      image: await loadImage(imageData), photoPosition
    })));
    if (controller.signal.aborted) throw new Error("Загрузка прервана.");
    const cards = decoded.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    if (!cards.length) throw new Error("Не удалось открыть изображения. Попробуйте ещё раз.");

    resultsGrid.classList.toggle("ready-catalog", ready);
    resultsGrid.append(...cards.map(({ image, photoPosition }, index) => ready
      ? createReadyCard(image, occasion, index)
      : createGeneratedCard(image, occasion, index, photo, photoPosition)));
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
photoInput.addEventListener("change", choosePhoto);
photoRemove.addEventListener("click", () => {
  photoSelection += 1;
  photoLoading = false;
  discardSelectedPhoto();
  photoInput.value = "";
  photoInput.focus();
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (photoLoading) {
    setStatus("Подождите, пока откроется фото.", false, photoMessage);
    return;
  }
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
