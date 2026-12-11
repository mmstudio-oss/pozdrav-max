function setupNewYearPhoto({ callApi, downloadImage, getMaxInitData, loadImage, sendCard, setStatus, botChatUrl }) {
  const form = document.getElementById("photoForm");
  const fields = document.getElementById("photoFields");
  const picker = document.getElementById("portraitFile");
  const fileName = document.getElementById("portraitName");
  const preview = document.getElementById("portraitPreview");
  const permission = document.getElementById("portraitPermission");
  const generate = document.getElementById("generatePhoto");
  const status = document.getElementById("photoStatus");
  const result = document.getElementById("photoResult");
  const heading = document.getElementById("photoResultTitle");
  const canvas = document.getElementById("photoCanvas");
  const greeting = document.getElementById("photoGreeting");
  const share = document.getElementById("sharePhoto");
  const shareStatus = document.getElementById("photoShareStatus");
  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
  let previewUrl = "";
  let activeRequest;
  let portrait;
  let shareKey;

  function clearPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
    preview.removeAttribute("src");
    preview.hidden = true;
    fileName.textContent = "Файл не выбран";
  }

  function reset() {
    activeRequest?.abort();
    activeRequest = null;
    portrait = null;
    shareKey = null;
    clearPreview();
    form.reset();
    greeting.value = "";
    fields.disabled = false;
    generate.textContent = "Создать новогоднее фото";
    setStatus("", false, status);
    setStatus("", false, shareStatus);
    result.hidden = true;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawPhoto() {
    const ctx = canvas.getContext("2d");
    const { width, height } = canvas;
    ctx.drawImage(portrait, 0, 0, width, height);
    const caption = greeting.value.trim();
    if (caption) {
      const shade = ctx.createLinearGradient(0, height - 460, 0, height);
      shade.addColorStop(0, "transparent");
      shade.addColorStop(1, "rgba(12, 9, 21, .85)");
      ctx.fillStyle = shade;
      ctx.fillRect(0, height - 460, width, 460);
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#fff8de";
      ctx.font = "700 68px 'Noto Serif Card', Georgia, serif";
      const lines = [""];
      for (const word of caption.split(/\s+/)) {
        const index = lines.length - 1;
        const joined = lines[index] ? `${lines[index]} ${word}` : word;
        if (lines[index] && lines.length < 2 && ctx.measureText(joined).width > width - 190) lines.push(word);
        else lines[index] = joined;
      }
      lines.forEach((line, index) => ctx.fillText(line, width / 2, height - 120 - (lines.length - 1 - index) * 84, width - 190));
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.font = "500 24px system-ui, sans-serif";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0, 0, 0, .8)";
    ctx.fillStyle = "#fff";
    ctx.strokeText("создано в Поздравь", width - 30, height - 24);
    ctx.fillText("создано в Поздравь", width - 30, height - 24);
    canvas.setAttribute("aria-label", caption ? `Новогоднее фото. ${caption}` : "Новогоднее фото");
    shareKey = {};
    share.disabled = false;
    share.textContent = "Отправить в MAX";
    setStatus("", false, shareStatus);
  }

  picker.addEventListener("change", () => {
    clearPreview();
    permission.checked = false;
    const photo = picker.files[0];
    if (!photo) {
      setStatus("", false, status);
      return;
    }
    if (!allowedTypes.includes(photo.type) || photo.size > 8 * 1024 * 1024) {
      picker.value = "";
      setStatus("Выберите JPG, PNG или WebP до 8 МБ.", true, status);
      return;
    }
    previewUrl = URL.createObjectURL(photo);
    preview.src = previewUrl;
    preview.hidden = false;
    fileName.textContent = photo.name;
    setStatus("", false, status);
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (activeRequest) return;
    const file = picker.files[0];
    if (!file) {
      setStatus("Сначала загрузите портрет.", true, status);
      picker.focus();
      return;
    }
    if (!getMaxInitData()) {
      setStatus("Чтобы создать новогоднее фото, откройте «Поздравь» в MAX.", true, status);
      const link = document.createElement("a");
      link.href = `${botChatUrl}?startapp=nyphoto`;
      link.textContent = "Открыть в MAX";
      status.append(" ", link);
      return;
    }
    const style = form.elements.photoStyle.value;
    const controller = new AbortController();
    activeRequest = controller;
    const timeout = setTimeout(() => controller.abort(), 120000);
    fields.disabled = true;
    generate.textContent = "Создаём фото…";
    setStatus("Примеряем образ. Это может занять до двух минут.", false, status);
    try {
      const imageData = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Не удалось прочитать файл. Выберите фото ещё раз."));
        reader.readAsDataURL(file);
      });
      if (activeRequest !== controller || controller.signal.aborted) return;
      const response = await callApi("/api/new-year-photo", { style, imageData }, controller.signal);
      if (typeof response.imageData !== "string" || !response.imageData.startsWith("data:image/jpeg;base64,")) {
        throw new Error("Сервер не вернул готовое фото. Попробуйте ещё раз.");
      }
      const image = await loadImage(response.imageData).catch(() => {
        throw new Error("Не удалось открыть готовое фото. Попробуйте ещё раз.");
      });
      if (activeRequest !== controller) return;
      portrait = image;
      greeting.value = "";
      drawPhoto();
      result.hidden = false;
      form.reset();
      clearPreview();
      setStatus("", false, status);
      if (!result.closest("[hidden]")) heading.focus();
    } catch (error) {
      if (activeRequest === controller) {
        setStatus(controller.signal.aborted ? "Ответ занял слишком много времени. Попробуйте ещё раз." : error.message, true, status);
      }
    } finally {
      clearTimeout(timeout);
      if (activeRequest === controller) {
        activeRequest = null;
        fields.disabled = false;
        generate.textContent = "Создать новогоднее фото";
      }
    }
  });

  greeting.addEventListener("input", () => {
    if (portrait) drawPhoto();
  });
  document.fonts?.ready.then(() => {
    if (portrait && greeting.value.trim()) drawPhoto();
  });
  document.getElementById("downloadPhoto").addEventListener("click", () => {
    if (!portrait) return;
    downloadImage(canvas.toDataURL("image/jpeg", .95), "pozdrav-new-year.jpg");
    setStatus("Фото готово к сохранению.", false, shareStatus);
  });
  share.addEventListener("click", () => {
    const currentKey = shareKey;
    if (!portrait || !currentKey) return;
    sendCard(() => canvas.toDataURL("image/jpeg", .94), share, shareStatus, {
      kind: "new-year-photo",
      shareKey: currentKey,
      isCurrent: () => shareKey === currentKey
    });
  });

  return { reset, hasWork: () => Boolean(activeRequest || portrait || picker.files.length) };
}
