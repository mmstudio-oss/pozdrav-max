const API_BASE_URL = "https://mmstudio-oss-pozdrav-max-5bd2.twc1.net";
const CARD_WIDTH = 1440;
const CARD_HEIGHT = 1800;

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
const moreReadyButton = document.getElementById("moreReady");
const readyPageStatus = document.getElementById("readyPageStatus");
const variantTemplate = document.getElementById("variantTemplate");
const readyModal = document.getElementById("readyModal");
const readyModalCanvas = document.getElementById("readyModalCanvas");
const readyModalImage = document.getElementById("readyModalImage");
const readyModalDownload = document.getElementById("readyModalDownload");
const readyModalSend = document.getElementById("readyModalSend");
const readyModalStatus = document.getElementById("readyModalStatus");

let mode = "create";
let activeRequest;
let activeShare;
let nextReadyCursor = null;
let readySelection = null;
let shareDraftDatabase;

function setStatus(message, isError = false, element = statusMessage) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function getMaxInitData() {
  const initData = window.WebApp?.initData;
  return typeof initData === "string" ? initData : "";
}

function shareDraftUser() {
  try {
    const user = JSON.parse(new URLSearchParams(getMaxInitData()).get("user"));
    return user?.id == null ? "" : String(user.id);
  } catch {
    return "";
  }
}

async function withShareDraft(userId, action) {
  if (!userId || !window.indexedDB) return;
  if (!shareDraftDatabase) {
    shareDraftDatabase = new Promise((resolve, reject) => {
      const request = indexedDB.open("pozdrav-share", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  const database = await shareDraftDatabase;
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("drafts", "readwrite");
    const request = action(transaction.objectStore("drafts"), userId);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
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
    error.code = data.code;
    error.botChatUrl = data.botChatUrl;
    throw error;
  }
  return data;
}

function loadImage(source) {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

function readyImageSource(source) {
  // S3 objects may have an incorrect image type even though the bytes are a GIF.
  return source.replace(/^data:image\/(?!gif;)[^;,]+(?=;base64,R0lGOD[dl]h)/i, "data:image/gif");
}

function drawFullBleed(ctx, image, width, height) {
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  const horizontal = width / sourceWidth >= height / sourceHeight;
  const sourceLength = horizontal ? sourceWidth : sourceHeight;
  const targetLength = horizontal ? width : height;
  const scale = horizontal ? height / sourceHeight : width / sourceWidth;
  const extraPerEdge = (targetLength - sourceLength * scale) / 2;
  if (extraPerEdge < 0.5) {
    ctx.drawImage(image, 0, 0, width, height);
    return;
  }

  const drawBand = (from, to, start, end) => {
    if (horizontal) {
      ctx.drawImage(image, from, 0, to - from, sourceHeight, start, 0, end - start, height);
    } else {
      ctx.drawImage(image, 0, from, sourceWidth, to - from, 0, start, width, end - start);
    }
  };

  // Spread the extra space across both edges, tapering the stretch toward the centre.
  const edgeLength = sourceLength * 0.20;
  const bands = 24;
  let from = 0;
  let start = 0;
  for (let band = 1; band <= bands; band += 1) {
    const progress = band / bands;
    const to = edgeLength * progress;
    const end = Math.round(to * scale + extraPerEdge * progress * (2 - progress));
    drawBand(from, to, start, end);
    drawBand(sourceLength - to, sourceLength - from, targetLength - end, targetLength - start);
    from = to;
    start = end;
  }
  drawBand(edgeLength, sourceLength - edgeLength, start, targetLength - start);
}

function drawPostcard(canvas, image, generated) {
  const ctx = canvas.getContext("2d", { alpha: false });
  const { width, height } = canvas;
  ctx.fillStyle = "#f7f4ef";
  ctx.fillRect(0, 0, width, height);

  if (!generated) {
    const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    const imageWidth = image.naturalWidth * scale;
    const imageHeight = image.naturalHeight * scale;
    ctx.drawImage(image, (width - imageWidth) / 2, (height - imageHeight) / 2, imageWidth, imageHeight);
    return;
  }

  drawFullBleed(ctx, image, width, height);
  ctx.save();
  ctx.font = "500 23px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(0, 0, 0, 0.7)";
  ctx.fillStyle = "#fff";
  const signature = "создано в Поздравь";
  ctx.strokeText(signature, width - 24, height - 18);
  ctx.fillText(signature, width - 24, height - 18);
  ctx.restore();
}

function fileName(occasion, index, extension = "png") {
  return `pozdrav-${occasion}-${index + 1}.${extension}`;
}

function downloadImage(source, name) {
  const link = document.createElement("a");
  link.download = name;
  link.href = source;
  link.click();
}

function downloadCard(canvas, name, status) {
  downloadImage(canvas.toDataURL("image/png"), name);
  setStatus("PNG готов к сохранению.", false, status);
}

function openMaxLink(event) {
  if (!getMaxInitData() || typeof window.WebApp?.openMaxLink !== "function") return;
  try {
    window.WebApp.openMaxLink(event.currentTarget.href);
    event.preventDefault();
  } catch {
    // Keep normal link navigation available if the bridge fails.
  }
}

async function sendCard(imageData, button, status, isCurrent = () => button.isConnected) {
  const request = {};
  const userId = shareDraftUser();
  activeShare = request;
  const canShare = () => activeShare === request && isCurrent();
  button.disabled = true;
  setStatus("Готовим открытку к отправке…", false, status);
  try {
    if (!getMaxInitData() || typeof window.WebApp?.shareMaxContent !== "function") {
      throw new Error("Откройте мини-приложение в MAX, чтобы отправить открытку.");
    }
    const result = await callApi("/api/send-card", {
      imageData,
      caption: "🎁 Открытка из «Поздравь»"
    });

    if (!canShare()) return;
    if (!result.mid) throw new Error("Не удалось подготовить открытку к отправке.");
    setStatus("Выберите чат в MAX.", false, status);
    const share = await window.WebApp.shareMaxContent({ mid: result.mid, chatType: "DIALOG" });
    if (share?.status === "shared") {
      withShareDraft(userId, (store, key) => {
        const saved = store.get(key);
        saved.onsuccess = () => {
          if (saved.result?.imageData === imageData) store.delete(key);
        };
        return saved;
      }).catch(() => {});
    }
    if (canShare()) {
      if (share?.status === "shared") setStatus("Открытка отправлена.", false, status);
      else if (share?.status === "cancelled") setStatus("", false, status);
    }
  } catch (error) {
    if (!canShare()) return;
    setStatus(error.message || "Не удалось отправить открытку.", true, status);
    if (error.code === "max_chat_required" && /^https:\/\/max\.ru\/[a-z0-9_][a-z0-9_.-]*$/i.test(error.botChatUrl)) {
      const draft = { imageData, occasion: occasionInput.value };
      await withShareDraft(userId, (store, key) => store.put(draft, key)).catch(() => {});
      if (!canShare()) return;
      const link = document.createElement("a");
      link.href = error.botChatUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Открыть чат с ботом";
      link.addEventListener("click", openMaxLink);
      status.append(" ", link, ". Затем вернитесь и повторите отправку.");
    }
  } finally {
    if (isCurrent()) {
      if (activeShare !== request) setStatus("", false, status);
      button.disabled = false;
    }
    if (activeShare === request) activeShare = null;
  }
}

function createGeneratedCard(image, occasion, index, savedImageData) {
  const card = document.importNode(variantTemplate.content.firstElementChild, true);
  const canvas = card.querySelector("canvas");
  const status = card.querySelector(".js-card-status");
  const download = card.querySelector(".js-download");
  const send = card.querySelector(".js-send");
  canvas.setAttribute("aria-label", `Открытка ${index + 1}`);
  drawPostcard(canvas, image, !savedImageData);

  download.addEventListener("click", () => downloadCard(canvas, fileName(occasion, index), status));
  send.addEventListener("click", () => sendCard(savedImageData || canvas.toDataURL("image/png"), send, status));
  return card;
}

function createReadyCard(image, imageData, occasion, index) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ready-catalog-thumb";
  button.setAttribute("aria-label", `Открыть готовую открытку ${index + 1}`);

  const isGif = /^data:image\/gif[;,]/i.test(imageData);
  if (isGif) {
    image.alt = "";
    image.className = "ready-gif";
    button.append(image);
  } else {
    const canvas = document.createElement("canvas");
    canvas.width = CARD_WIDTH / 4;
    canvas.height = CARD_HEIGHT / 4;
    canvas.setAttribute("aria-hidden", "true");
    drawPostcard(canvas, image, false);
    button.append(canvas);
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const fullSizeImage = isGif ? null : await loadImage(imageData);
      if (!button.isConnected || readyModal.open) return;
      if (isGif) readyModalImage.src = imageData;
      else drawPostcard(readyModalCanvas, fullSizeImage, false);
      readyModalImage.hidden = !isGif;
      readyModalCanvas.hidden = isGif;
      readySelection = {
        name: fileName(occasion, index, isGif ? "gif" : "png"),
        gifSource: isGif ? imageData : null
      };
      readyModalDownload.textContent = isGif ? "Скачать GIF" : "Скачать";
      readyModalSend.textContent = isGif ? "Отправить GIF в MAX" : "Отправить в MAX";
      readyModalSend.disabled = false;
      setStatus("", false, readyModalStatus);
      readyModal.showModal();
    } catch {
      if (button.isConnected) setStatus("Не удалось открыть открытку. Попробуйте ещё раз.", true, readyPageStatus);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function clearResults() {
  resultsSection.hidden = true;
  setStatus("", false, resultsStatus);
  setStatus("", false, readyPageStatus);
  resultsGrid.replaceChildren();
  nextReadyCursor = null;
  moreReadyButton.hidden = true;
  moreReadyButton.disabled = false;
  moreReadyButton.textContent = "Ещё открытки";
}

async function loadCards({ more = false } = {}) {
  const ready = mode === "ready";
  if (more && (!ready || activeRequest || !nextReadyCursor)) return;
  activeRequest?.abort();
  const occasion = occasionInput.value;
  const count = Number(variantCountInput.value);
  const payload = ready ? { occasion, variantCount: 6, cursor: more ? nextReadyCursor : null } : {
    occasion,
    recipientName: nameInput.value.trim(),
    details: detailsInput.value.trim(),
    variantCount: count
  };

  const controller = new AbortController();
  activeRequest = controller;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ready ? 45000 : 120000);

  const focusNext = more && document.activeElement === moreReadyButton;
  if (more) {
    moreReadyButton.disabled = true;
    moreReadyButton.textContent = "Загружаем…";
    setStatus("", false, readyPageStatus);
  } else {
    clearResults();
    retryCatalogButton.hidden = true;
    formFields.disabled = !ready;
    generateButton.textContent = ready ? "СОЗДАТЬ" : "Создаём открытки…";
    setStatus(ready ? "Загружаем готовые открытки…" : "Яндекс рисует открытки и надписи. Это может занять пару минут.");
  }

  try {
    const path = ready ? "/api/ready-card-variants" : "/api/generate-postcards";
    const { images, nextCursor } = await callApi(path, payload, controller.signal);
    if (!Array.isArray(images) || (!images.length && !more)) throw new Error("Сервис пока не вернул открытки.");

    const decoded = await Promise.allSettled(images.map(async ({ imageData }) => {
      const source = ready ? readyImageSource(imageData) : imageData;
      return { image: await loadImage(source), imageData: source };
    }));
    if (controller.signal.aborted) throw new Error("Загрузка прервана.");
    const cards = decoded.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    if (!cards.length && !more) throw new Error("Не удалось открыть изображения. Попробуйте ещё раз.");

    const startIndex = resultsGrid.childElementCount;
    const elements = cards.map(({ image, imageData }, index) => ready
      ? createReadyCard(image, imageData, occasion, startIndex + index)
      : createGeneratedCard(image, occasion, index));
    resultsGrid.classList.toggle("ready-catalog", ready);
    resultsGrid.append(...elements);
    resultsTitle.textContent = ready ? "Готовые открытки" : "Ваши открытки";
    resultsSection.hidden = false;
    if (ready) {
      nextReadyCursor = typeof nextCursor === "string" ? nextCursor : null;
      moreReadyButton.hidden = !nextReadyCursor;
      moreReadyButton.textContent = "Ещё открытки";
      if (more && !cards.length) {
        setStatus(nextReadyCursor ? "На этой странице не удалось открыть открытки." : "Все доступные открытки показаны.", false, readyPageStatus);
      }
      if (focusNext) elements[0]?.focus();
    }
    if (!ready && cards.length < count) {
      setStatus(`Удалось создать ${cards.length} из ${count} открыток.`, false, resultsStatus);
    }
    if (!ready) resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
    setStatus("");
  } catch (error) {
    if (activeRequest !== controller) return;
    const message = timedOut
      ? "Прошло слишком много времени. Попробуйте ещё раз."
      : error.message || "Не удалось загрузить открытки. Попробуйте ещё раз.";
    if (more) {
      if (error.status === 409) nextReadyCursor = null;
      moreReadyButton.textContent = nextReadyCursor ? "Ещё открытки" : "Обновить каталог";
      setStatus(message, true, readyPageStatus);
    } else if (ready && error.status === 404) {
      setStatus("Для этого повода пока нет готовых открыток.");
    } else {
      retryCatalogButton.hidden = !ready;
      setStatus(message, true);
    }
  } finally {
    clearTimeout(timeout);
    if (activeRequest === controller) {
      activeRequest = null;
      formFields.disabled = false;
      generateButton.textContent = "СОЗДАТЬ";
      moreReadyButton.disabled = false;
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
retryCatalogButton.addEventListener("click", () => loadCards());
moreReadyButton.addEventListener("click", () => loadCards({ more: Boolean(nextReadyCursor) }));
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
readyModal.addEventListener("close", () => {
  if (!readyModal.open) {
    readySelection = null;
    readyModalImage.removeAttribute("src");
  }
});
readyModalDownload.addEventListener("click", () => {
  if (!readySelection) return;
  if (!readySelection.gifSource) {
    downloadCard(readyModalCanvas, readySelection.name, readyModalStatus);
  } else {
    downloadImage(readySelection.gifSource, readySelection.name);
    setStatus("GIF готов к сохранению.", false, readyModalStatus);
  }
});
readyModalSend.addEventListener("click", () => {
  const selected = readySelection;
  if (!selected) return;
  const imageData = selected.gifSource || readyModalCanvas.toDataURL("image/png");
  sendCard(imageData, readyModalSend, readyModalStatus, () => readyModal.open && readySelection === selected);
});

async function restoreShareDraft() {
  try {
    const draft = await withShareDraft(shareDraftUser(), (store, key) => store.get(key));
    if (!draft) return;
    const image = await loadImage(draft.imageData);
    if (mode !== "create" || activeRequest || !resultsSection.hidden) return;
    const isGif = draft.imageData.startsWith("data:image/gif;");
    resultsGrid.classList.toggle("ready-catalog", isGif);
    resultsGrid.append(isGif
      ? createReadyCard(image, draft.imageData, draft.occasion, 0)
      : createGeneratedCard(image, draft.occasion, 0, draft.imageData));
    resultsTitle.textContent = "Открытка для отправки";
    resultsSection.hidden = false;
  } catch {
    // A browser can disable local storage. The current session still works.
  }
}

document.getElementById("developerContact")?.addEventListener("click", openMaxLink);

try {
  window.WebApp?.ready?.();
} catch (error) {
  console.warn("MAX Bridge пока недоступен:", error);
}
restoreShareDraft();
