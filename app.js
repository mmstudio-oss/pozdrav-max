const API_BASE_URL = "https://mmstudio-oss-pozdrav-max-5bd2.twc1.net";
const BOT_CHAT_URL = "https://max.ru/id744409967543_2_bot";
const CARD_WIDTH = 1440;
const CARD_HEIGHT = 1800;
const READY_OCCASION = "mother";

const createModeButton = document.getElementById("createMode");
const readyModeButton = document.getElementById("readyMode");
const photoModeButton = document.getElementById("photoMode");
const photoStudio = document.getElementById("photoStudio");
const photoAvailability = document.getElementById("photoAvailability");
const photoIntro = document.getElementById("photoIntro");
const photoForm = document.getElementById("photoForm");
const form = document.getElementById("cardForm");
const formFields = document.getElementById("formFields");
const occasionInput = document.getElementById("occasion");
const nameInput = document.getElementById("name");
const detailsInput = document.getElementById("details");
const variantCountInput = document.getElementById("variantCount");
const creationFields = document.getElementById("creationFields");
const generateButton = document.getElementById("generateButton");
const retryCatalogButton = document.getElementById("retryCatalog");
const resumeShareButton = document.getElementById("resumeShare");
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
const preparedShares = new WeakMap();
let launchUserId = shareDraftUser();
let lastVersionCheck = 0;
let lastPhotoAvailabilityCheck = 0;
let photoAvailable = false;
const newYearPhoto = setupNewYearPhoto({ callApi, downloadImage, getMaxInitData, loadImage, sendCard, setStatus, botChatUrl: BOT_CHAT_URL });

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
    error.generationLimitMessage = data.generationLimitMessage;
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

function fitGreetings(ctx, text, family, maxWidth, maxHeight, maxSize) {
  const words = text.trim().replace(/(^| )(а|в|и|к|о|с|у|до|за|из|на|не|об|от|по) (?=\S)/giu, "$1$2\u00a0").split(" ");
  for (let size = maxSize; ; size = Math.max(20, Math.floor(size * 0.9))) {
    const font = `700 ${size}px ${family}`;
    ctx.font = font;
    const lines = [""];
    for (const word of words) {
      const line = lines.at(-1);
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) lines.push(word);
      else lines[lines.length - 1] = next;
    }
    if (lines.length === 2) {
      let bestDifference = Math.abs(ctx.measureText(lines[0]).width - ctx.measureText(lines[1]).width);
      for (let i = 1; i < words.length; i += 1) {
        const first = words.slice(0, i).join(" ");
        const second = words.slice(i).join(" ");
        const firstWidth = ctx.measureText(first).width;
        const secondWidth = ctx.measureText(second).width;
        const difference = Math.abs(firstWidth - secondWidth);
        if (firstWidth <= maxWidth && secondWidth <= maxWidth && difference < bestDifference) {
          lines[0] = first;
          lines[1] = second;
          bestDifference = difference;
        }
      }
    }
    const leading = Math.ceil(size * 1.19);
    const height = lines.length * leading;
    if ((height <= maxHeight && lines.every(line => ctx.measureText(line).width <= maxWidth)) || size === 20) {
      return { font, lines, leading, height };
    }
  }
}

function drawGreeting(ctx, greeting, width, height) {
  const textWidth = width * 0.84;
  const headline = fitGreetings(ctx, greeting.headline, '"Noto Serif Card", Georgia, serif', textWidth, height * 0.18, 122);
  const wish = fitGreetings(ctx, greeting.wish, '"Noto Sans Card", system-ui, sans-serif', textWidth, height * 0.15, 65);
  const gap = Math.round(height * 0.012);
  const blockHeight = headline.height + wish.height + gap;
  const textTop = Math.max(height * 0.065, height * 0.2 - blockHeight / 2);

  const sample = document.createElement("canvas");
  sample.width = 24;
  sample.height = 10;
  const sampler = sample.getContext("2d");
  sampler.drawImage(ctx.canvas, (width - textWidth) / 2, textTop, textWidth, blockHeight, 0, 0, 24, 10);
  const pixels = sampler.getImageData(0, 0, 24, 10).data;
  const brightness = [];
  for (let i = 0; i < pixels.length; i += 4) {
    brightness.push(0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]);
  }
  brightness.sort((a, b) => a - b);
  const darkText = brightness[120] >= 144;
  const edge = darkText ? brightness[24] : brightness[215];
  const shade = darkText
    ? Math.min(0.68, Math.max(0, (177 - edge) / Math.max(1, 245 - edge)))
    : Math.min(0.68, Math.max(0, (edge - 94) / Math.max(1, edge - 24)));
  const shadeColor = darkText ? "252,242,229" : "25,15,29";
  const ink = darkText ? "#2b1729" : "#fff9eb";

  if (shade > 0) {
    const end = textTop + blockHeight + height * 0.07;
    const gradient = ctx.createLinearGradient(0, 0, 0, end);
    gradient.addColorStop(0, `rgba(${shadeColor},${shade})`);
    gradient.addColorStop((textTop + blockHeight) / end, `rgba(${shadeColor},${shade})`);
    gradient.addColorStop(1, `rgba(${shadeColor},0)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, end);
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = ink;
  let top = textTop;
  for (const block of [headline, wish]) {
    ctx.font = block.font;
    for (const line of block.lines) {
      ctx.fillText(line, Math.round(width / 2), Math.round(top + block.leading / 2), textWidth);
      top += block.leading;
    }
    top += gap;
  }
}

function drawPostcard(canvas, image, generated, greeting) {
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
  if (greeting) {
    ctx.save();
    drawGreeting(ctx, greeting, width, height);
    ctx.restore();
  }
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

function appendBotChatLink(status, href, after, label = "Открыть чат с ботом") {
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  link.addEventListener("click", openMaxLink);
  status.append(" ", link, after);
}

async function sendCard(getImageData, button, status, { occasion, kind, shareKey = button, isCurrent = () => button.isConnected }) {
  if (syncLaunchAccount()) return;
  if (activeShare) {
    setStatus("Дождитесь окончания предыдущей отправки.", false, status);
    return;
  }
  const request = {};
  const userId = shareDraftUser();
  activeShare = request;
  const canShare = () => activeShare === request && shareDraftUser() === userId && isCurrent();
  const prepared = preparedShares.get(shareKey);
  const isPhoto = kind === "new-year-photo";
  const itemName = isPhoto ? "фото" : "открытку";
  let draft;
  button.disabled = true;
  try {
    if (!userId || typeof window.WebApp?.shareMaxContent !== "function") {
      throw new Error(`Откройте мини-приложение в MAX, чтобы отправить ${itemName}.`);
    }
    if (prepared?.userId === userId) {
      setStatus("Выберите чат в MAX.", false, status);
      // The bridge requires a fresh click. Open it before awaiting any other work.
      const share = await window.WebApp.shareMaxContent({ mid: prepared.mid, chatType: "DIALOG" });
      if (share?.status === "shared") {
        if (isPhoto) {
          if (shareDraftUser() === userId) void callApi("/api/new-year-photo/shared", {}).catch(() => {});
        } else {
          await withShareDraft(userId, (store, key) => {
            const saved = store.get(key);
            saved.onsuccess = () => {
              if (saved.result?.mid === prepared.mid) store.delete(key);
            };
            return saved;
          }).catch(() => {});
        }
        preparedShares.delete(shareKey);
        if (canShare()) {
          button.textContent = prepared.label;
          setStatus(isPhoto ? "Фото отправлено." : "Открытка отправлена.", false, status);
        }
      } else if (share?.status === "cancelled") {
        if (canShare()) setStatus("", false, status);
      } else {
        throw new Error("MAX не вернул статус отправки.");
      }
      return;
    }

    setStatus(`Готовим ${itemName} к отправке…`, false, status);
    const label = button.textContent;
    draft = { imageData: getImageData(), occasion };
    const result = await callApi("/api/send-card", { imageData: draft.imageData, kind });
    if (typeof result.mid !== "string" || !result.mid) throw new Error(`Не удалось подготовить ${itemName} к отправке.`);
    draft.mid = result.mid;
    if (!isPhoto) await withShareDraft(userId, (store, key) => store.put(draft, key)).catch(() => {});
    if (syncLaunchAccount() || activeShare !== request) return;
    preparedShares.set(shareKey, { userId, mid: result.mid, label });
    if (!canShare()) return;
    button.textContent = "Выбрать чат";
    setStatus(isPhoto ? "Фото готово. Нажмите «Выбрать чат»." : "Открытка готова. Нажмите «Выбрать чат».", false, status);
  } catch (error) {
    if (draft && !isPhoto) await withShareDraft(userId, (store, key) => store.put(draft, key)).catch(() => {});
    if (!canShare()) return;
    if (prepared?.userId === userId) {
      console.warn("MAX не открыл выбор чата:", error?.error?.code || error?.code);
      setStatus("MAX не открыл выбор чата. Повторите попытку или", true, status);
      appendBotChatLink(status, BOT_CHAT_URL, ` и перешлите ${itemName} оттуда.`, "откройте чат с ботом");
    } else if (error?.status === 401) {
      setStatus(isPhoto
        ? "Не удалось подтвердить сеанс MAX. Скачайте фото и отправьте его из чата."
        : "Не удалось подтвердить сеанс MAX. Откройте приложение заново и нажмите «Продолжить отправку открытки».", true, status);
    } else {
      setStatus(error?.message || `Не удалось подготовить ${itemName} к отправке.`, true, status);
      if (error?.code === "max_chat_required" && /^https:\/\/max\.ru\/[a-z0-9_][a-z0-9_.-]*$/i.test(error.botChatUrl)) {
        appendBotChatLink(status, error.botChatUrl, ". Затем вернитесь и повторите отправку.");
      }
    }
  } finally {
    if (isCurrent()) {
      if (activeShare !== request) setStatus("", false, status);
      button.disabled = false;
    }
    if (activeShare === request) activeShare = null;
  }
}

function createGeneratedCard(image, occasion, index, { greeting, draft } = {}) {
  const card = document.importNode(variantTemplate.content.firstElementChild, true);
  const canvas = card.querySelector("canvas");
  const status = card.querySelector(".js-card-status");
  const download = card.querySelector(".js-download");
  const send = card.querySelector(".js-send");
  canvas.setAttribute("aria-label", greeting ? `${greeting.headline} ${greeting.wish}` : `Открытка ${index + 1}`);
  drawPostcard(canvas, image, !draft, greeting);
  if (draft?.mid) {
    preparedShares.set(send, { userId: launchUserId, mid: draft.mid, label: send.textContent });
    send.textContent = "Выбрать чат";
  }

  download.addEventListener("click", () => downloadCard(canvas, fileName(occasion, index), status));
  send.addEventListener("click", () => sendCard(() => draft?.imageData || canvas.toDataURL("image/png"), send, status, { occasion }));
  return card;
}

function createReadyCard(image, imageData, occasion, index, preparedMid) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ready-catalog-thumb";
  button.setAttribute("aria-label", `Открыть готовую открытку ${index + 1}`);

  const isGif = /^data:image\/gif[;,]/i.test(imageData);
  const sendLabel = isGif ? "Отправить GIF в MAX" : "Отправить в MAX";
  if (preparedMid) preparedShares.set(button, { userId: launchUserId, mid: preparedMid, label: sendLabel });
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
        occasion,
        shareKey: button,
        name: fileName(occasion, index, isGif ? "gif" : "png"),
        gifSource: isGif ? imageData : null
      };
      readyModalDownload.textContent = isGif ? "Скачать GIF" : "Скачать";
      readyModalSend.textContent = preparedShares.has(button) ? "Выбрать чат" : sendLabel;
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
  if (syncLaunchAccount()) return;
  const ready = mode === "ready";
  if (more && (!ready || activeRequest || !nextReadyCursor)) return;
  activeRequest?.abort();
  const occasion = ready ? READY_OCCASION : occasionInput.value;
  const count = Number(variantCountInput.value);
  const payload = ready ? { occasion, variantCount: 6, cursor: more ? nextReadyCursor : null } : {
    occasion,
    recipientName: nameInput.value.trim(),
    details: detailsInput.value.trim(),
    variantCount: count,
    typesetGreeting: true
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
    if (ready) clearResults();
    retryCatalogButton.hidden = true;
    resumeShareButton.hidden = true;
    formFields.disabled = !ready;
    generateButton.textContent = ready ? "СОЗДАТЬ" : "Создаём открытки…";
    setStatus(ready ? "Загружаем открытки ко Дню матери…" : "Создаём иллюстрации и поздравления. Это может занять пару минут.");
  }

  let generationLimitMessage;
  try {
    const path = ready ? "/api/ready-card-variants" : "/api/generate-postcards";
    const data = await callApi(path, payload, controller.signal);
    const { images, nextCursor } = data;
    generationLimitMessage = data.generationLimitMessage;
    if (!Array.isArray(images) || (!images.length && !more)) throw new Error("Сервис пока не вернул открытки.");

    const decoded = await Promise.allSettled(images.map(async ({ imageData, greeting }) => {
      const source = ready ? readyImageSource(imageData) : imageData;
      return { image: await loadImage(source), imageData: source, greeting };
    }));
    if (!ready && decoded.some(item => item.status === "fulfilled" && item.value.greeting)) {
      await Promise.allSettled([
        document.fonts?.load('700 100px "Noto Serif Card"', "Ёё, День матери!"),
        document.fonts?.load('700 64px "Noto Sans Card"', "Ёё, День матери!")
      ]);
    }
    if (controller.signal.aborted) throw new Error("Загрузка прервана.");
    if (syncLaunchAccount()) return;
    const cards = decoded.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    if (!cards.length && !more) throw new Error("Не удалось открыть изображения. Попробуйте ещё раз.");

    if (!ready) clearResults();
    const startIndex = resultsGrid.childElementCount;
    const elements = cards.map(({ image, imageData, greeting }, index) => ready
      ? createReadyCard(image, imageData, occasion, startIndex + index)
      : createGeneratedCard(image, occasion, index, { greeting }));
    resultsGrid.classList.toggle("ready-catalog", ready);
    resultsGrid.append(...elements);
    resultsTitle.textContent = ready ? "День матери" : "Ваши открытки";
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
    if (!ready) {
      const partial = cards.length < count ? `Удалось создать ${cards.length} из ${count} открыток.` : "";
      setStatus([partial, generationLimitMessage].filter(Boolean).join(" "), false, resultsStatus);
      resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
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
      const notice = generationLimitMessage || error.generationLimitMessage;
      setStatus([message, notice].filter(Boolean).join(" "), true);
    }
  } finally {
    clearTimeout(timeout);
    if (activeRequest === controller) {
      activeRequest = null;
      formFields.disabled = false;
      generateButton.textContent = "СОЗДАТЬ";
      moreReadyButton.disabled = false;
      refreshShareDraftButton();
    }
  }
}

function changeMode(nextMode, { fresh = false } = {}) {
  if (nextMode === mode && !fresh) return;
  activeRequest?.abort();
  activeRequest = null;
  mode = nextMode;

  const photo = mode === "photo";
  createModeButton.setAttribute("aria-pressed", String(mode === "create"));
  readyModeButton.setAttribute("aria-pressed", String(mode === "ready"));
  photoModeButton.setAttribute("aria-pressed", String(photo));
  form.hidden = photo;
  photoStudio.hidden = !photo;
  creationFields.hidden = mode !== "create";
  formFields.disabled = false;
  generateButton.textContent = "СОЗДАТЬ";
  retryCatalogButton.hidden = true;
  resumeShareButton.hidden = true;
  clearResults();
  setStatus("");
  if (mode === "ready") loadCards();
  if (mode === "create") refreshShareDraftButton();
}

function launchMode() {
  const signedStart = new URLSearchParams(getMaxInitData()).get("start_param");
  const query = new URLSearchParams(window.location.search);
  const start = signedStart || query.get("WebAppStartParam") || query.get("startapp");
  return ["nyphoto", "nyphoto_share"].includes(start) ? "photo" : "create";
}

async function checkPhotoAvailability() {
  const now = Date.now();
  if (document.hidden || now - lastPhotoAvailabilityCheck < 30000) return;
  lastPhotoAvailabilityCheck = now;
  try {
    const response = await fetch(`${API_BASE_URL}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) throw new Error("Health check failed");
    const health = await response.json();
    photoAvailable = health.newYearPhotoConfigured === true;
  } catch {
    // Keep an already available studio usable after a temporary network error.
  }
  photoAvailability.hidden = photoAvailable;
  photoAvailability.textContent = "Фотостудия пока недоступна. Попробуйте зайти позже.";
  photoModeButton.hidden = !photoAvailable;
  photoIntro.hidden = !photoAvailable;
  photoForm.hidden = !photoAvailable;
}

function syncLaunchAccount(fresh = false) {
  const userId = shareDraftUser();
  if (!fresh && userId === launchUserId) return false;
  launchUserId = userId;
  activeShare = null;
  if (readyModal.open) readyModal.close();
  readySelection = null;
  readyModalImage.removeAttribute("src");
  readyModalCanvas.getContext("2d").clearRect(0, 0, readyModalCanvas.width, readyModalCanvas.height);
  form.reset();
  newYearPhoto.reset();
  changeMode(launchMode(), { fresh: true });
  return true;
}

async function checkPublishedVersion() {
  const now = Date.now();
  if (document.hidden || now - lastVersionCheck < 30000) return;
  lastVersionCheck = now;
  try {
    const manifest = new URL("release.json", window.location.href);
    manifest.searchParams.set("_", String(now));
    const response = await fetch(manifest, { cache: "no-store" });
    if (!response.ok) return;
    const { version } = await response.json();
    const current = document.documentElement.dataset.version;
    if (!/^\d+\.\d+\.\d+$/.test(version) || version.localeCompare(current, "en", { numeric: true }) <= 0) return;
    if (activeRequest || activeShare || !resultsSection.hidden || newYearPhoto.hasWork()) return;
    const destination = new URL(window.location.href);
    if (destination.searchParams.get("pozdrav_release") === version) return;
    destination.searchParams.set("pozdrav_release", version);
    window.location.replace(destination.href);
  } catch {
    // Keep the current screen usable if the version check is unavailable.
  }
}

createModeButton.addEventListener("click", () => changeMode("create"));
readyModeButton.addEventListener("click", () => changeMode("ready"));
photoModeButton.addEventListener("click", () => changeMode("photo"));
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
  sendCard(() => selected.gifSource || readyModalCanvas.toDataURL("image/png"), readyModalSend, readyModalStatus, {
    occasion: selected.occasion,
    shareKey: selected.shareKey,
    isCurrent: () => readyModal.open && readySelection === selected
  });
});

function canResumeShareDraft() {
  return mode === "create" && !activeRequest && resultsSection.hidden;
}

async function refreshShareDraftButton() {
  const userId = launchUserId;
  resumeShareButton.hidden = true;
  if (!userId || !canResumeShareDraft()) return;
  try {
    const key = await withShareDraft(userId, (store, id) => store.getKey(id));
    if (launchUserId === userId && key !== undefined && canResumeShareDraft()) resumeShareButton.hidden = false;
  } catch {
    // A browser can disable local storage.
  }
}

async function restoreShareDraft() {
  if (syncLaunchAccount() || !canResumeShareDraft()) return;
  const userId = launchUserId;
  resumeShareButton.disabled = true;
  try {
    const draft = await withShareDraft(userId, (store, key) => store.get(key));
    if (!draft) return;
    const image = await loadImage(draft.imageData);
    if (syncLaunchAccount() || userId !== launchUserId || !canResumeShareDraft()) return;
    const isGif = draft.imageData.startsWith("data:image/gif;");
    resultsGrid.classList.toggle("ready-catalog", isGif);
    resultsGrid.append(isGif
      ? createReadyCard(image, draft.imageData, draft.occasion, 0, draft.mid)
      : createGeneratedCard(image, draft.occasion, 0, { draft }));
    resultsTitle.textContent = "Открытка для отправки";
    resultsSection.hidden = false;
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch {
    // A browser can disable local storage. The current session still works.
  } finally {
    resumeShareButton.disabled = false;
    refreshShareDraftButton();
  }
}

resumeShareButton.addEventListener("click", restoreShareDraft);
window.addEventListener("pageshow", (event) => {
  syncLaunchAccount(event.persisted);
  checkPublishedVersion();
  checkPhotoAvailability();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    syncLaunchAccount();
    checkPublishedVersion();
    checkPhotoAvailability();
  }
});
document.getElementById("developerContact")?.addEventListener("click", openMaxLink);

try {
  window.WebApp?.ready?.();
} catch (error) {
  console.warn("MAX Bridge пока недоступен:", error);
}
form.reset();
if (!syncLaunchAccount()) changeMode(launchMode(), { fresh: true });
checkPublishedVersion();
checkPhotoAvailability();
