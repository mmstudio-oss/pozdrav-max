import { createHash } from "node:crypto";
import sharp from "sharp";

const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_CACHE_MS = 5 * 60 * 1000;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_DATA_URL_LENGTH = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 30;
const MAX_UPLOAD_PIXELS = 24 * 1024 * 1024;
const MAX_CONCURRENT = 3;
const inputFormats = new Set(["jpeg", "png", "webp"]);
const scenes = new Map([
  ["tree", "An editorial Christmas portrait beside a decorated fir tree with warm golden bokeh, subtle red decorations and soft window light. Elegant burgundy or ivory winter clothing. Use realistic photography and natural skin texture."],
  ["snow", "A realistic portrait in an enchanted snowy pine forest at blue hour. A warm wool winter coat, subtle falling snow, soft reflected light on the face, deep blue and silver tones."],
  ["retro", "A hand-painted mid-century Russian New Year postcard on fine-grained warm paper, in watercolor and colored pencil. Muted evergreen and warm cranberry, snowy fir branches, wool winter coat. The portrait likeness should remain immediately recognizable."]
]);

export const NEW_YEAR_PHOTO_PARAM = "nyphoto";
export const NEW_YEAR_PHOTO_SHARE_PARAM = "nyphoto_share";

function logPhotoEvent(event, details = {}) {
  console.info(JSON.stringify({ feature: "new_year_photo", event, ...details }));
}

async function normalizePortrait(imageData) {
  const [header, encoded, ...extra] = imageData.split(",");
  if (!/^data:image\/(?:jpeg|png|webp);base64$/.test(header) ||
      !encoded || extra.length || encoded.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(encoded)) {
    throw new Error("Выберите фото в формате JPG, PNG или WebP.");
  }
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length > MAX_UPLOAD_BYTES) throw new Error("Выберите фото размером до 8 МБ.");
  try {
    const photo = sharp(buffer, { limitInputPixels: MAX_UPLOAD_PIXELS });
    const { format, width, height, pages } = await photo.metadata();
    if (!inputFormats.has(format) || !width || !height || Math.min(width, height) < 160 || (pages || 1) > 1) {
      throw new Error("Invalid portrait");
    }
    return await photo.rotate()
      .resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    throw new Error("Фото не удалось прочитать. Выберите статичный JPG, PNG или WebP размером от 160 × 160 до 24 Мп.");
  }
}

async function editPhoto(photo, scene, apiKey, model) {
  const form = new FormData();
  form.append("image", new Blob([photo], { type: "image/jpeg" }), "portrait.jpg");
  form.append("model", model);
  form.append("input_fidelity", "high");
  form.append("quality", "medium");
  form.append("size", "1024x1536");
  form.append("output_format", "jpeg");
  form.append("output_compression", "90");
  form.append("prompt", [
    "Edit the supplied photo into a portrait of exactly the same person. Preserve face geometry, expression, visible age, skin tone and identifying features.",
    "Change the surroundings, wardrobe and lighting. Keep the original camera angle and put the face near the upper third, safely inside the central 4:5 crop of this vertical image.",
    "Leave some room beneath the person in the composition for an optional greeting. Do not render text, captions, logos, borders or watermarks.",
    scene
  ].join(" "));
  const response = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(105000)
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (data.error?.code === "moderation_blocked") {
      return null;
    }
    throw new Error(`image_edit_http_${response.status}`);
  }
  const data = await response.json();
  const result = data.data?.[0]?.b64_json;
  if (typeof result !== "string" || !result) throw new Error("image_edit_missing_result");
  return sharp(Buffer.from(result, "base64"), { limitInputPixels: MAX_UPLOAD_PIXELS })
    .resize(1440, 1800, { fit: "cover", position: "centre" })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export function registerNewYearPhotos(app, { validateMaxInitData, rateAllowed }) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const model = "gpt-image-1.5";
  const budgetEnv = Number(process.env.NEW_YEAR_PHOTO_DAILY_BUDGET || 50);
  const dailyBudget = Number.isSafeInteger(budgetEnv) && budgetEnv > 0 ? budgetEnv : 50;
  const pending = new Set();
  const completed = new Map();

  app.post("/api/new-year-photo", async (req, res) => {
    res.set("Cache-Control", "no-store");
    let auth;
    try {
      auth = validateMaxInitData(req.body?.initData);
    } catch {
      return res.status(401).json({ error: "Не удалось подтвердить сеанс MAX. Откройте «Поздравь» заново в MAX." });
    }
    if (!apiKey) return res.status(503).json({ error: "Новогодняя фотостудия пока недоступна. Загляните позже." });
    const { style, imageData } = req.body;
    if (!scenes.has(style)) return res.status(400).json({ error: "Выберите один из новогодних образов." });
    if (typeof imageData !== "string" || imageData.length > MAX_DATA_URL_LENGTH) {
      return res.status(400).json({ error: "Выберите фото размером до 8 МБ." });
    }
    const { userId } = auth;
    const fingerprint = createHash("sha256").update(style).update(imageData).digest("hex");
    const previous = completed.get(userId);
    if (previous?.fingerprint === fingerprint && previous.result) {
      return res.json({ imageData: previous.result });
    }
    const availableAt = previous?.availableAt || 0;
    if (availableAt > Date.now()) {
      const retryAfter = Math.ceil((availableAt - Date.now()) / 1000);
      return res.set("Retry-After", String(retryAfter)).status(429).json({
        code: "photo_limit_reached",
        error: `Одно фото доступно раз в сутки. Следующая попытка через ${Math.ceil(retryAfter / 3600)} ч.`
      });
    }
    if (pending.has(userId)) return res.status(409).json({ error: "Ваше новогоднее фото уже создаётся." });
    if (pending.size >= MAX_CONCURRENT) {
      return res.status(503).json({ error: "Фотостудия сейчас занята. Попробуйте через минуту." });
    }
    pending.add(userId);
    try {
      let photo;
      try {
        photo = await normalizePortrait(imageData);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      if (!rateAllowed("nyphoto:global", dailyBudget, DAY_MS)) {
        return res.status(429).json({ error: "Фотостудия достигла дневного лимита. Попробуйте завтра." });
      }
      const result = await editPhoto(photo, scenes.get(style), apiKey, model);
      if (!result) return res.status(422).json({ error: "С этим снимком не получилось создать портрет. Попробуйте другое фото." });
      const source = `data:image/jpeg;base64,${result.toString("base64")}`;
      const entry = { availableAt: Date.now() + DAY_MS, fingerprint, result: source };
      completed.set(userId, entry);
      setTimeout(() => { delete entry.result; }, RETRY_CACHE_MS).unref();
      setTimeout(() => completed.delete(userId), DAY_MS).unref();
      const viaShare = new URLSearchParams(req.body.initData).get("start_param") === NEW_YEAR_PHOTO_SHARE_PARAM;
      logPhotoEvent("generated", { style, viaShare });
      res.json({ imageData: source });
    } catch (error) {
      const reason = /^image_edit_[a-z_]+\d*$/.test(error.message || "") ? error.message : error.name;
      logPhotoEvent("error", { reason });
      res.status(502).json({ error: "Фотостудия не успела создать фото. Попробуйте ещё раз." });
    } finally {
      pending.delete(userId);
    }
  });

  app.post("/api/new-year-photo/shared", (req, res) => {
    try {
      const { userId } = validateMaxInitData(req.body?.initData);
      if (rateAllowed(`nyphoto:shared:${userId}`, 10, DAY_MS)) logPhotoEvent("shared");
      res.sendStatus(204);
    } catch {
      res.sendStatus(401);
    }
  });

  return Boolean(apiKey);
}
