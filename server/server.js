import express from "express";
import cors from "cors";
import crypto from "node:crypto";
import { registerNewYearPhotos, NEW_YEAR_PHOTO_MODEL, NEW_YEAR_PHOTO_SHARE_PARAM } from "./new-year-photo.js";
import {
  buildPostcardArtworkPrompt,
  buildPostcardPrompt,
  personalizePostcard,
  generatePostcardWishes,
  getPostcardOccasion,
  normalizeRecipientName,
  POSTCARD_TEXT_MODEL
} from "./postcards.js";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "";
const YANDEX_API_KEY = process.env.YANDEX_API_KEY || "";
const YANDEX_FOLDER_ID = process.env.YANDEX_FOLDER_ID || "";
const PHOTO_LIBRARY_MANIFEST_URL = process.env.PHOTO_LIBRARY_MANIFEST_URL || "";
const ALLOW_BROWSER_AI_GENERATION = String(process.env.ALLOW_BROWSER_PREVIEW || process.env.ALLOW_BROWSER_AI_GENERATION || "false").toLowerCase() === "true";
const INIT_DATA_MAX_AGE_SECONDS = Number(process.env.INIT_DATA_MAX_AGE_SECONDS || 86400);
const MAX_WELCOME_PATH = "/api/max/welcome";
const MAX_WELCOME_URL = `https://mmstudio-oss-pozdrav-max-5bd2.twc1.net${MAX_WELCOME_PATH}`;
const MAX_WELCOME_SECRET = crypto.createHmac("sha256", BOT_TOKEN).update(MAX_WELCOME_PATH).digest("hex");

if (!FRONTEND_ORIGIN) { console.error("ОШИБКА: не задан FRONTEND_ORIGIN"); process.exit(1); }
if (!YANDEX_API_KEY) { console.error("ОШИБКА: не задан YANDEX_API_KEY"); process.exit(1); }
if (!YANDEX_FOLDER_ID) { console.error("ОШИБКА: не задан YANDEX_FOLDER_ID"); process.exit(1); }
if (!BOT_TOKEN) { console.error("ОШИБКА: не задан BOT_TOKEN"); process.exit(1); }

app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === FRONTEND_ORIGIN) return callback(null, true);
    callback(new Error("Origin not allowed"));
  },
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type"]
}));
app.use(express.json({ limit: "20mb" }));

const rateMap = new Map();
let photoManifestCache = null;
let botChatLinkCache = null;
let botWelcomeWebhookActive = false;
const welcomeDeliveries = new Map();
const PHOTO_MANIFEST_CACHE_MS = 10 * 60 * 1000;
const READY_CARD_PAGE_SIZE = 6;
const GENERATION_LIMIT = 5;
const GENERATION_WINDOW_MS = 60 * 60 * 1000;
function rateAllowed(key, maxRequests, windowMs) {
  const now = Date.now();
  const current = rateMap.get(key);
  if (!current || now - current.startedAt >= windowMs) {
    rateMap.set(key, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= maxRequests) return false;
  current.count += 1;
  return true;
}

function useGenerationSlot(res, userId) {
  const key = `gen:${userId}`;
  const allowed = rateAllowed(key, GENERATION_LIMIT, GENERATION_WINDOW_MS);
  const counter = rateMap.get(key);
  if (allowed) {
    if (counter.count < GENERATION_LIMIT) return { allowed };
    // The full cooldown starts when the last generation is used.
    counter.startedAt = Date.now();
    return { allowed, notice: "Лимит генераций исчерпан. Новые генерации будут доступны через 1 час." };
  }

  const retryAfter = Math.max(1, Math.ceil((counter.startedAt + GENERATION_WINDOW_MS - Date.now()) / 1000));
  const minutes = Math.ceil(retryAfter / 60);
  const wait = minutes >= 60 ? "1 час." : `${minutes} мин.`;
  res.set("Retry-After", String(retryAfter)).status(429).json({
    code: "generation_limit_reached",
    error: `Лимит генераций исчерпан. Попробуйте через ${wait}`
  });
  return { allowed };
}

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex")); }
  catch { return false; }
}

function validateMaxInitData(initData) {
  if (!initData || typeof initData !== "string") throw new Error("Отсутствует initData MAX.");
  const params = new URLSearchParams(initData);
  const seen = new Set();
  const pairs = [];
  let receivedHash = "";
  for (const [key, value] of params.entries()) {
    if (seen.has(key)) throw new Error(`Параметр ${key} повторяется.`);
    seen.add(key);
    if (key === "hash") receivedHash = value;
    else pairs.push([key, value]);
  }
  if (!receivedHash) throw new Error("В initData отсутствует hash.");
  pairs.sort(([a], [b]) => a.localeCompare(b));
  const launchParams = pairs.map(([key, value]) => `${key}=${value}`).join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const calculatedHash = crypto.createHmac("sha256", secretKey).update(launchParams).digest("hex");
  if (!safeEqualHex(receivedHash, calculatedHash)) throw new Error("Подпись initData MAX не совпала.");
  const authDateRaw = params.get("auth_date");
  if (!authDateRaw || !/^\d+$/.test(authDateRaw)) throw new Error("Некорректный auth_date.");
  const authDate = Number(authDateRaw);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate > nowSeconds + 60 || nowSeconds - authDate > INIT_DATA_MAX_AGE_SECONDS) throw new Error("Данные запуска MAX устарели.");
  const userRaw = params.get("user");
  if (!userRaw) throw new Error("MAX не передал данные пользователя.");
  let user; try { user = JSON.parse(userRaw); } catch { throw new Error("Не удалось разобрать пользователя MAX."); }
  if (user?.id == null) throw new Error("В данных MAX отсутствует user.id.");
  return { userId: String(user.id), user, authDate };
}

function validateOrUseBrowserMode(initData) {
  if (initData) return validateMaxInitData(initData);
  if (!ALLOW_BROWSER_AI_GENERATION) {
    throw new Error("Генерация из обычного браузера запрещена. Откройте приложение через MAX или временно включите ALLOW_BROWSER_AI_GENERATION=true.");
  }
  return { userId: "browser-preview", user: { id: "browser-preview" }, authDate: Math.floor(Date.now() / 1000) };
}

function readPostcardAttachment(imageData, newYearPhoto) {
  const expectedHeader = newYearPhoto ? /^data:(image\/(jpeg));base64,/ : /^data:(image\/(png|gif));base64,/;
  const header = typeof imageData === "string" && expectedHeader.exec(imageData);
  if (!header) throw new Error(newYearPhoto ? "Ожидается новогоднее фото JPG." : "Ожидается открытка PNG или GIF.");
  const [, contentType, extension] = header;
  const buffer = Buffer.from(imageData.slice(header[0].length), "base64");
  const maxSize = (extension === "gif" ? 12 : 8) * 1024 * 1024;
  if (buffer.length === 0 || buffer.length > maxSize) throw new Error("Файл открытки пустой или слишком большой.");
  if (extension === "jpeg") {
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) throw new Error("Переданный файл не похож на JPG.");
    return { buffer, contentType, extension: "jpg" };
  }
  if (extension === "gif") {
    const signature = buffer.toString("ascii", 0, 6);
    if (signature !== "GIF87a" && signature !== "GIF89a") throw new Error("Переданный файл не похож на GIF.");
    return { buffer, contentType, extension };
  }
  const pngSignature = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSignature)) throw new Error("Переданный файл не похож на PNG.");
  return { buffer, contentType, extension };
}

function getOccasionMeta(occasion) {
  const map = {
    birthday: { ru: "день рождения", theme: "subtle festive details, soft bokeh, delicate floral elements, refined birthday atmosphere" },
    anniversary: { ru: "юбилей", theme: "elegant milestone celebration, refined festive atmosphere, tasteful celebratory details" },
    wedding: { ru: "свадьба", theme: "romantic wedding atmosphere, elegant florals, rings, silk, soft celebratory light" },
    relationship_anniversary: { ru: "годовщина отношений или свадьбы", theme: "romantic anniversary mood, shared memories, elegant flowers, warm intimate light" },
    mother: { ru: "открытка для мамы", theme: "elegant flowers, gentle feminine atmosphere, warm care, peonies or garden flowers" },
    father: { ru: "открытка для папы", theme: "warm masculine elegance, restrained premium details, confidence, family warmth" },
    grandmother: { ru: "открытка для бабушки", theme: "gentle garden flowers, warm home atmosphere, tenderness, family care" },
    grandfather: { ru: "открытка для дедушки", theme: "warm dignified atmosphere, classic details, family respect, calm rich light" },
    love_man: { ru: "романтическая открытка любимому мужчине", theme: "romantic but refined atmosphere, warm lights, elegant masculine details, emotional depth" },
    love_woman: { ru: "романтическая открытка любимой женщине", theme: "romantic elegant flowers, warm glow, tenderness, graceful premium mood" },
    morning: { ru: "утреннее поздравление", theme: "soft sunlight through the window, morning glow, coffee or flowers, airy calm mood" },
    night: { ru: "пожелание спокойной ночи", theme: "deep blue and violet palette, moonlight, dreamy calm atmosphere, soft glow" },
    thanks: { ru: "открытка благодарности", theme: "warm sincere gratitude, elegant light, subtle flowers or thoughtful details" },
    sorry: { ru: "открытка с извинением", theme: "gentle sincere atmosphere, calm soft light, emotional restraint, hope and reconciliation" },
    get_well: { ru: "пожелание скорейшего выздоровления", theme: "fresh light, green leaves, calm optimism, clean uplifting atmosphere" },
    housewarming: { ru: "новоселье", theme: "beautiful cozy home, warm lights, elegant interior details, welcoming atmosphere" },
    newborn: { ru: "рождение ребёнка", theme: "soft tender newborn atmosphere, delicate pastel details, warmth, family joy" },
    march8: { ru: "8 Марта", theme: "spring flowers, elegant feminine atmosphere, fresh light, tulips or mimosa, graceful celebration" },
    feb23: { ru: "23 Февраля", theme: "restrained masculine celebration, confidence, strength, elegant dark or neutral details" },
    newyear: { ru: "Новый год", theme: "premium winter celebration, warm garlands, festive glow, snow, elegant seasonal details" },
    christmas: { ru: "Рождество", theme: "warm Christmas light, candles, subtle winter decor, peaceful family atmosphere" },
    easter: { ru: "Пасха", theme: "spring light, elegant Easter decor, flowers, gentle festive atmosphere, warmth and hope" }
  };
  return map[occasion] || map.birthday;
}

function getStyleMeta(visualStyle) {
  const map = {
    premium: { style: "luxury editorial, premium lifestyle magazine aesthetic, cinematic lighting, refined composition, rich depth, expensive look", palette: "elegant color palette, warm highlights, sophisticated contrast" },
    soft: { style: "soft pastel editorial, airy elegant mood, delicate composition, romantic refined aesthetic", palette: "pastel palette, soft creamy tones, subtle blush and floral colors" },
    modern: { style: "minimal modern editorial, clean premium composition, fashionable contemporary design, polished visual balance", palette: "clean refined palette, stylish contrast, elegant dark or neutral accents" }
  };
  return map[visualStyle] || map.premium;
}

const variantConcepts = [
  {
    artDirection: "airy botanical fine-art photography, delicate flowers framing one side, luminous natural daylight, creamy pastel atmosphere, graceful depth of field",
    composition: "asymmetric composition with decorative elements mostly around the edges and a generous calm open area for typography",
    mood: "gentle, emotional, elegant, light, refined"
  },
  {
    artDirection: "luxury editorial still life, sophisticated premium materials, subtle ribbons or glass or elegant decorative objects, cinematic side lighting, polished magazine aesthetic",
    composition: "strong clean geometry and an intentionally different focal point from the floral variant, with broad uncluttered negative space",
    mood: "expensive, restrained, stylish, modern, dramatic"
  },
  {
    artDirection: "joyful contemporary celebration, vivid but tasteful colors, glowing bokeh, festive particles or abstract light, dynamic visual rhythm, fresh modern photography",
    composition: "energetic diagonal or layered composition with a clearly different camera angle and a large readable calm zone",
    mood: "bright, optimistic, lively, celebratory, expressive"
  }
];

function buildPrompt({ occasion, visualStyle, recipientName, details, variantIndex }) {
  const occasionMeta = getOccasionMeta(occasion);
  const styleMeta = getStyleMeta(visualStyle);
  const concept = variantConcepts[variantIndex % variantConcepts.length];
  const personHint = details ? `Subtle inspiration from the recipient: ${details}.` : "";
  const nameHint = recipientName ? `The card is intended for a person named ${recipientName}, but never render the name or any text.` : "";

  return [
    "Create a premium vertical greeting card background, portrait orientation.",
    `Occasion: ${occasionMeta.ru}.`,
    `ART DIRECTION FOR THIS VARIANT: ${concept.artDirection}.`,
    `COMPOSITION: ${concept.composition}.`,
    `MOOD: ${concept.mood}.`,
    `Overall visual style: ${styleMeta.style}.`,
    `Palette guidance: ${styleMeta.palette}.`,
    `Occasion details: ${occasionMeta.theme}.`,
    personHint,
    nameHint,
    "This result must look substantially different from other variants: use a different focal object, lighting setup, composition, and visual rhythm.",
    "Reserve a large calm area with low visual detail for later typography, but do not add any text yourself.",
    "No letters, no words, no captions, no logos, no watermarks, no fake typography.",
    "High aesthetic quality, balanced composition, realistic professional photography or premium editorial illustration depending on the art direction."
  ].filter(Boolean).join(" ");
}

async function maxFetch(url, options = {}) {
  const response = await fetch(url, options);
  const raw = await response.text();
  let data = {};
  if (raw) {
    try { data = JSON.parse(raw); }
    catch { data = { raw }; }
  }
  return { response, data };
}

function normalizeImageQuality(value) {
  return ["low", "medium", "high"].includes(value) ? value : "low";
}

function qualityTimeoutMs(quality) {
  if (quality === "high") return 130000;
  if (quality === "medium") return 105000;
  return 80000;
}

async function generateOneImageWithYandex({ occasion, visualStyle, recipientName, details, variantIndex, quality = "low" }) {
  const prompt = buildPrompt({ occasion, visualStyle, recipientName, details, variantIndex });
  const image = await requestYandexImage(prompt, normalizeImageQuality(quality));
  return { ...image, promptPreview: prompt };
}

async function requestYandexImage(prompt, quality, cancelSignal) {
  const timeout = AbortSignal.timeout(qualityTimeoutMs(quality));
  const signal = cancelSignal ? AbortSignal.any([timeout, cancelSignal]) : timeout;

  try {
    const response = await fetch("https://ai.api.cloud.yandex.net/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Api-Key ${YANDEX_API_KEY}`,
        "Content-Type": "application/json",
        "OpenAI-Project": YANDEX_FOLDER_ID
      },
      body: JSON.stringify({
        model: `art://${YANDEX_FOLDER_ID}/aliceai-image-art-3.0`,
        prompt,
        size: "1024x1536",
        quality,
        n: 1,
        response_format: "b64_json",
        output_format: "png"
      }),
      signal
    });

    const raw = await response.text();
    let data = {};
    if (raw) {
      try { data = JSON.parse(raw); }
      catch { data = { raw }; }
    }

    if (!response.ok) {
      const message =
        data?.error?.message ||
        data?.message ||
        data?.error ||
        data?.raw ||
        response.status;
      throw new Error(`Yandex AI Studio: ${message}`);
    }

    const b64 = data?.data?.[0]?.b64_json;
    if (!b64 || typeof b64 !== "string") {
      throw new Error("Yandex AI Studio не вернул изображение в формате b64_json.");
    }

    return { imageData: `data:image/png;base64,${b64}` };
  } catch (error) {
    if (timeout.aborted) throw new Error("Yandex AI не ответил вовремя. Попробуйте ещё раз.");
    throw error;
  }
}

function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function shuffleReadyCards(urls, seed) {
  // A cursor carries the same seed so every page sees the same shuffled order.
  return [...urls.values()]
    .map(url => ({ url, rank: crypto.createHmac("sha256", seed).update(url.href).digest() }))
    .sort((first, second) => Buffer.compare(first.rank, second.rank))
    .map(({ url }) => url);
}

function validateManifestUrl() {
  if (!PHOTO_LIBRARY_MANIFEST_URL) {
    throw new Error("Облачная база фото не настроена: добавьте PHOTO_LIBRARY_MANIFEST_URL в Timeweb.");
  }

  let url;
  try {
    url = new URL(PHOTO_LIBRARY_MANIFEST_URL);
  } catch {
    throw new Error("PHOTO_LIBRARY_MANIFEST_URL содержит некорректный URL.");
  }

  if (url.protocol !== "https:") {
    throw new Error("PHOTO_LIBRARY_MANIFEST_URL должен начинаться с https://");
  }

  return url;
}

async function loadPhotoManifest() {
  const manifestUrl = validateManifestUrl();

  if (photoManifestCache && photoManifestCache.expiresAt > Date.now()) {
    return photoManifestCache;
  }

  const response = await fetch(manifestUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000)
  });

  const raw = await response.text();

  if (!response.ok) {
    throw new Error(`Не удалось загрузить manifest.json из S3: HTTP ${response.status}`);
  }

  if (raw.length > 1024 * 1024) {
    throw new Error("manifest.json слишком большой.");
  }

  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new Error("manifest.json содержит некорректный JSON.");
  }

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest.json имеет неправильную структуру.");
  }

  photoManifestCache = {
    manifest,
    manifestUrl,
    origin: manifestUrl.origin,
    expiresAt: Date.now() + PHOTO_MANIFEST_CACHE_MS
  };

  return photoManifestCache;
}

function getManifestEntries(manifest, occasion, visualStyle) {
  const exact = manifest?.[occasion]?.[visualStyle];
  if (Array.isArray(exact) && exact.length) return exact;

  const occasionBlock = manifest?.[occasion];
  if (occasionBlock && typeof occasionBlock === "object") {
    const combined = Object.values(occasionBlock)
      .filter(Array.isArray)
      .flat();
    if (combined.length) return combined;
  }

  const fallback = manifest?.default;
  if (Array.isArray(fallback) && fallback.length) return fallback;

  return [];
}

function getReadyManifestEntries(manifest, occasion, visualStyle) {
  const readyRoot = manifest?.ready;
  const exact = readyRoot?.[occasion]?.[visualStyle];
  if (Array.isArray(exact) && exact.length) return exact;

  const occasionBlock = readyRoot?.[occasion];
  if (occasionBlock && typeof occasionBlock === "object") {
    const combined = Object.values(occasionBlock)
      .filter(Array.isArray)
      .flat();
    if (combined.length) return combined;
  }

  const fallback = readyRoot?.default;
  if (Array.isArray(fallback) && fallback.length) return fallback;
  return [];
}

function resolvePhotoUrl(entry, manifestUrl, allowedOrigin) {
  const raw = typeof entry === "string" ? entry : entry?.url || entry?.file;

  if (!raw || typeof raw !== "string") {
    throw new Error("В manifest.json найдено некорректное описание фотографии.");
  }

  let url;
  try {
    url = new URL(raw, manifestUrl);
  } catch {
    throw new Error("В manifest.json найден некорректный URL фотографии.");
  }

  if (url.protocol !== "https:") {
    throw new Error("Фотографии в облачной базе должны быть доступны по HTTPS.");
  }

  if (url.origin !== allowedOrigin) {
    throw new Error("Фотографии должны находиться в том же S3-домене, что и manifest.json.");
  }

  return url;
}

async function downloadCloudPhoto(url) {
  const response = await fetch(url, {
    headers: { Accept: "image/*" },
    signal: AbortSignal.timeout(8000)
  });

  if (!response.ok) {
    throw new Error(`Не удалось скачать фото из S3: HTTP ${response.status}`);
  }

  const contentType = response.headers.get("content-type") || "image/jpeg";
  if (!contentType.startsWith("image/")) {
    throw new Error("Объект в S3 не является изображением.");
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > 12 * 1024 * 1024) {
    throw new Error("Фото из S3 пустое или слишком большое.");
  }

  return `data:${contentType};base64,${buffer.toString("base64")}`;
}

async function getCloudPhotoVariants({ occasion, visualStyle, variantCount }) {
  const loaded = await loadPhotoManifest();
  const entries = getManifestEntries(loaded.manifest, occasion, visualStyle);

  if (entries.length < variantCount) {
    throw new Error(`В облачной базе недостаточно фото для ${occasion}/${visualStyle}. Нужно минимум ${variantCount}.`);
  }

  const candidates = shuffle(entries);
  const images = [];

  for (const entry of candidates) {
    if (images.length >= variantCount) break;

    try {
      const url = resolvePhotoUrl(entry, loaded.manifestUrl, loaded.origin);
      const imageData = await downloadCloudPhoto(url);
      images.push({ imageData });
    } catch (error) {
      console.warn("Пропускаем фото из облачной базы:", error.message);
    }
  }

  if (images.length < variantCount) {
    throw new Error("Не удалось загрузить достаточно фотографий из облачной базы.");
  }

  return images;
}

async function getReadyCardVariantsFromCloud({ occasion, visualStyle, variantCount, cursor }) {
  const loaded = await loadPhotoManifest();
  const entries = getReadyManifestEntries(loaded.manifest, occasion, visualStyle);
  const paginated = cursor !== undefined;
  if (!entries.length && !cursor) return { images: [], nextCursor: null };

  const urls = new Map();
  for (const entry of entries) {
    try {
      const url = resolvePhotoUrl(entry, loaded.manifestUrl, loaded.origin);
      urls.set(url.href, url);
    } catch (error) {
      console.warn("Пропускаем путь к готовой открытке:", error.message);
    }
  }
  const revision = paginated
    ? crypto.createHash("sha256").update(JSON.stringify([occasion, visualStyle, [...urls.keys()]])).digest("hex").slice(0, 20)
    : "";
  const [requestedRevision, requestedOffset, requestedSeed] = cursor?.split(":") ?? [];
  const offset = cursor ? Number(requestedOffset) : 0;
  if (cursor && (requestedRevision !== revision || offset >= urls.size)) return null;
  const seed = paginated && cursor === null ? crypto.randomBytes(12).toString("hex") : requestedSeed;
  const candidates = seed
    ? shuffleReadyCards(urls, seed)
    : paginated ? [...urls.values()] : shuffle(urls.values());

  const images = [];
  let index = offset;

  while (index < candidates.length && images.length < variantCount) {
    const batch = candidates.slice(index, index + Math.min(READY_CARD_PAGE_SIZE, variantCount - images.length));
    const results = await Promise.allSettled(batch.map(downloadCloudPhoto));
    for (const result of results) {
      if (result.status === "fulfilled") images.push({ imageData: result.value });
      else console.warn("Пропускаем готовую открытку из S3:", result.reason.message);
    }
    index += batch.length;
  }

  if (!images.length && !cursor) {
    throw new Error("Не удалось загрузить ни одной готовой открытки из облачной базы.");
  }

  const nextCursor = paginated && index < candidates.length
    ? [revision, index, seed].filter(part => part !== undefined).join(":")
    : null;
  return { images, nextCursor };
}

function findImageToken(uploadInfo, uploadResult) {
  if (typeof uploadResult?.token === "string") return uploadResult.token;
  const photos = uploadResult?.photos;
  if (photos && typeof photos === "object") {
    for (const value of Object.values(photos)) {
      if (value && typeof value.token === "string") return value.token;
    }
  }
  if (typeof uploadInfo?.token === "string") return uploadInfo.token;
  return "";
}

async function uploadPostcardToMax({ buffer, contentType, extension }) {
  const createUpload = await maxFetch("https://platform-api2.max.ru/uploads?type=image", {
    method: "POST",
    headers: { Authorization: BOT_TOKEN, Accept: "application/json" }
  });
  if (!createUpload.response.ok || !createUpload.data?.url) {
    throw new Error(`MAX /uploads: ${createUpload.data?.message || createUpload.data?.error || createUpload.response.status}`);
  }
  const form = new FormData();
  form.append("data", new Blob([buffer], { type: contentType }), `pozdrav-${crypto.randomUUID()}.${extension}`);
  const uploaded = await maxFetch(createUpload.data.url, {
    method: "POST",
    headers: { Authorization: BOT_TOKEN },
    body: form
  });
  if (!uploaded.response.ok) {
    throw new Error(`MAX upload URL: ${uploaded.data?.message || uploaded.data?.error || uploaded.response.status}`);
  }
  const token = findImageToken(createUpload.data, uploaded.data);
  if (typeof token !== "string" || !token) throw new Error("MAX не вернул токен открытки.");
  return token;
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function sendPostcardToUser({ userId, token, botChatUrl, newYearPhoto }) {
  const text = newYearPhoto
    ? `🎄 <a href="${botChatUrl}?startapp=${NEW_YEAR_PHOTO_SHARE_PARAM}">Сделать своё новогоднее фото</a>`
    : `<a href="${botChatUrl}">Бот «Поздравь»</a>`;
  const delays = [0, 700, 1500, 3000];
  let lastError = "Неизвестная ошибка MAX.";
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (attempt > 0) await sleep(delays[attempt]);
    const result = await maxFetch(`https://platform-api2.max.ru/messages?user_id=${encodeURIComponent(userId)}&disable_link_preview=true`, {
      method: "POST",
      headers: {
        Authorization: BOT_TOKEN,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        text,
        format: "html",
        attachments: [{ type: "image", payload: { token } }],
        notify: false
      })
    });
    if (result.response.ok) {
      const mid = result.data?.message?.body?.mid || result.data?.body?.mid;
      if (!mid) throw new Error("MAX отправил сообщение, но не вернул mid.");
      return String(mid);
    }
    const code = result.data?.code || "";
    if (["error.not.found", "not.found", "chat.not.found"].includes(code) || result.response.status === 404) return null;
    const message = result.data?.message || result.data?.error || `HTTP ${result.response.status}`;
    lastError = `${code ? `${code}: ` : ""}${message}`;
    if (code !== "attachment.not.ready") break;
  }
  throw new Error(`MAX /messages: ${lastError}`);
}

function getBotChatLink() {
  if (!botChatLinkCache || Date.now() >= botChatLinkCache.expiresAt) {
    const previous = botChatLinkCache?.promise;
    const promise = maxFetch("https://platform-api2.max.ru/me", {
      headers: { Authorization: BOT_TOKEN, Accept: "application/json" },
      signal: AbortSignal.timeout(6000)
    }).then(({ response, data }) => {
      const username = data?.username;
      if (!response.ok || data?.is_bot !== true || typeof username !== "string" || !/^[a-z0-9_][a-z0-9_.-]{0,79}$/i.test(username)) return null;
      return `https://max.ru/${username}`;
    }).catch(() => null).then(url => url || previous || null);
    botChatLinkCache = { promise, expiresAt: Date.now() + 60000 };
  }
  return botChatLinkCache.promise;
}

async function registerBotWelcome() {
  const botChatUrl = await getBotChatLink();
  if (!botChatUrl) throw new Error("Не удалось получить ссылку на бота.");
  if (botChatUrl !== "https://max.ru/id744409967543_2_bot") return;
  const url = "https://platform-api2.max.ru/subscriptions";
  const headers = { Authorization: BOT_TOKEN, Accept: "application/json" };
  const current = await maxFetch(url, { headers, signal: AbortSignal.timeout(6000) });
  const subscriptions = current.data?.subscriptions;
  if (!current.response.ok || !Array.isArray(subscriptions)) throw new Error(`MAX GET /subscriptions: HTTP ${current.response.status}`);

  const existing = subscriptions.find(subscription => subscription.url === MAX_WELCOME_URL);
  if (subscriptions.some(subscription => subscription.url !== MAX_WELCOME_URL &&
    (subscription.update_types == null || subscription.update_types.includes("bot_started")))) {
    console.warn("MAX уже направляет события bot_started на другой вебхук.");
    return;
  }
  const updateTypes = existing && existing.update_types == null
    ? undefined
    : [...new Set([...(existing?.update_types || []), "bot_started"])];
  const registered = await maxFetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ url: MAX_WELCOME_URL, update_types: updateTypes, secret: MAX_WELCOME_SECRET }),
    signal: AbortSignal.timeout(6000)
  });
  if (!registered.response.ok || registered.data?.success !== true) {
    throw new Error(`MAX POST /subscriptions: ${registered.data?.code || `HTTP ${registered.response.status}`}`);
  }
  botWelcomeWebhookActive = true;
}

async function startBotWelcome() {
  for (const delay of [0, 5000, 15000, 45000]) {
    if (delay) await sleep(delay);
    try {
      await registerBotWelcome();
      return;
    } catch (error) {
      console.error("Не удалось подключить приветствие MAX:", error.message);
    }
  }
}

async function sendBotWelcome(userId) {
  const botChatUrl = await getBotChatLink();
  if (!botChatUrl) throw new Error("Не удалось получить ссылку на бота.");
  const result = await maxFetch(`https://platform-api2.max.ru/messages?user_id=${userId}`, {
    method: "POST",
    headers: { Authorization: BOT_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({
      text: "Привет! В «Поздравь» можно создать открытку или выбрать готовую. Чтобы начать, нажмите «Старт» ниже или откройте приложение через меню бота.",
      attachments: [{ type: "inline_keyboard", payload: { buttons: [[
        { type: "open_app", text: "Старт", web_app: botChatUrl }
      ]] } }]
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!result.response.ok || result.data?.success === false) {
    throw new Error(`MAX POST /messages (приветствие): ${result.data?.code || `HTTP ${result.response.status}`}`);
  }
}

app.post(MAX_WELCOME_PATH, async (req, res) => {
  if (!safeEqualHex(req.get("X-Max-Bot-Api-Secret"), MAX_WELCOME_SECRET)) return res.sendStatus(403);
  const { update_type: type, timestamp, user } = req.body || {};
  const userId = user?.user_id;
  if (type !== "bot_started" || !Number.isSafeInteger(userId) || userId <= 0 || user.is_bot || !Number.isSafeInteger(timestamp)) {
    return res.sendStatus(200);
  }

  // MAX can deliver the same start event more than once.
  const key = `${userId}:${timestamp}`;
  let delivery = welcomeDeliveries.get(key);
  if (!delivery) {
    delivery = sendBotWelcome(userId);
    welcomeDeliveries.set(key, delivery);
    delivery.then(
      () => setTimeout(() => welcomeDeliveries.delete(key), 8 * 60 * 60 * 1000).unref(),
      () => welcomeDeliveries.delete(key)
    );
  }
  try {
    await delivery;
    res.sendStatus(200);
  } catch (error) {
    console.error(error.message);
    res.sendStatus(502);
  }
});

app.get("/api/app-link", async (req, res) => {
  const botChatUrl = await getBotChatLink();
  if (!botChatUrl) return res.status(503).json({ error: "Ссылка запуска в MAX пока недоступна." });
  res.json({ url: `${botChatUrl}?startapp` });
});

const newYearPhotoConfigured = registerNewYearPhotos(app, { validateMaxInitData, rateAllowed });

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    service: "pozdrav-max-api",
    version: "4.14.21",
    postcardPromptVersion: "typeset-russian-1",
    imageModel: "aliceai-image-art-3.0",
    postcardTextModel: POSTCARD_TEXT_MODEL,
    cloudPhotoLibraryConfigured: Boolean(PHOTO_LIBRARY_MANIFEST_URL),
    readyCardLibrarySupported: true,
    newYearPhotoConfigured,
    newYearPhotoModel: NEW_YEAR_PHOTO_MODEL,
    botWelcomeWebhookActive,
    multiVariant: true
  });
});

app.post("/api/photo-variants", async (req, res) => {
  try {
    const { initData, occasion = "birthday", visualStyle = "premium", variantCount = 3 } = req.body || {};
    const auth = validateOrUseBrowserMode(initData);
    const count = Math.min(3, Math.max(2, Number(variantCount || 3)));
    const rateKey = `cloud-photos:${auth.userId}`;

    if (!rateAllowed(rateKey, 30, 10 * 60 * 1000)) {
      return res.status(429).json({ error: "Слишком много запросов к фотобазе. Попробуйте через несколько минут." });
    }

    const images = await getCloudPhotoVariants({
      occasion,
      visualStyle,
      variantCount: count
    });

    res.json({ ok: true, provider: "timeweb-s3", images });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "Внутренняя ошибка сервера.";
    const authError = /initData|подпись|auth_date|устарели|пользовател/i.test(message);
    res.status(authError ? 401 : 500).json({ error: message });
  }
});

app.post("/api/ready-card-variants", async (req, res) => {
  try {
    const { initData, occasion = "birthday", visualStyle, variantCount = 12, cursor } = req.body || {};
    const auth = validateOrUseBrowserMode(initData);
    if (cursor != null && (typeof cursor !== "string" || !/^[a-f0-9]{20}:[1-9]\d{0,14}(?::[a-f0-9]{24})?$/.test(cursor))) {
      return res.status(400).json({ error: "Некорректная страница каталога." });
    }
    const count = cursor === undefined
      ? Math.min(18, Math.max(1, Math.floor(Number(variantCount)) || 12))
      : READY_CARD_PAGE_SIZE;
    const rateKey = `ready-cards:${auth.userId}`;

    if (!rateAllowed(rateKey, 60, 10 * 60 * 1000)) {
      return res.status(429).json({ error: "Слишком много запросов к базе готовых открыток. Попробуйте через несколько минут." });
    }

    const page = await getReadyCardVariantsFromCloud({ occasion, visualStyle, variantCount: count, cursor });
    if (!page) return res.status(409).json({ error: "Каталог обновился. Загрузите его заново." });
    if (!page.images.length && !cursor) {
      return res.status(404).json({ error: "Для этого повода пока нет готовых открыток." });
    }
    const { images, nextCursor } = page;
    res.json(cursor === undefined
      ? { ok: true, provider: "timeweb-s3-ready", images }
      : { ok: true, provider: "timeweb-s3-ready", images, nextCursor });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "Внутренняя ошибка сервера.";
    const authError = /initData|подпись|auth_date|устарели|пользовател/i.test(message);
    res.status(authError ? 401 : 500).json({ error: message });
  }
});

app.post("/api/generate-postcards", async (req, res) => {
  const { initData, occasion = "birthday", recipientName, details, variantCount, typesetGreeting } = req.body || {};
  let auth;
  try {
    auth = validateOrUseBrowserMode(initData);
  } catch (error) {
    return res.status(401).json({ error: error.message });
  }

  const name = normalizeRecipientName(recipientName);
  if (typeof recipientName === "string" && recipientName.trim() && !name) {
    return res.status(400).json({ error: "Напишите имя русскими буквами или оставьте поле пустым." });
  }

  const slot = useGenerationSlot(res, auth.userId);
  if (!slot.allowed) return;

  const requestedCount = Number(variantCount);
  const count = requestedCount === 1 || requestedCount === 3 ? requestedCount : 2;
  const single = count === 1;
  const { headline, variants, singleVariant } = getPostcardOccasion(occasion);
  const selected = single ? [singleVariant] : shuffle(variants).slice(0, count);
  const cancel = new AbortController();
  res.once("close", () => cancel.abort());

  let wishes;
  try {
    wishes = await generatePostcardWishes({
      apiKey: YANDEX_API_KEY,
      folderId: YANDEX_FOLDER_ID,
      headline,
      directions: selected.map(([direction]) => direction),
      signal: cancel.signal,
      single
    });
  } catch (error) {
    if (cancel.signal.aborted) return;
    console.warn(`Используем готовый текст для открыток: ${error.message}`);
  }

  const results = await Promise.allSettled(selected.map(async ([direction, fallbackWish], index) => {
    const greeting = personalizePostcard(headline, wishes?.[index] || fallbackWish, name);
    const artwork = { direction, details, variantIndex: index };
    const prompt = typesetGreeting === true
      ? buildPostcardArtworkPrompt(artwork)
      : buildPostcardPrompt({ ...artwork, ...greeting, single });
    const image = await requestYandexImage(prompt, "medium", cancel.signal);
    return typesetGreeting === true ? { ...image, greeting } : image;
  }));
  if (cancel.signal.aborted) return;

  const images = results.filter((result) => result.status === "fulfilled").map((result) => result.value);
  if (images.length < count) {
    console.warn(`Yandex AI вернул ${images.length} из ${count} открыток.`);
  }
  if (!images.length) {
    return res.status(502).json({
      error: slot.notice
        ? "Не удалось создать открытки. Можно выбрать готовую открытку."
        : "Не удалось создать открытки. Попробуйте ещё раз или выберите готовую.",
      generationLimitMessage: slot.notice
    });
  }
  res.json({ ok: true, images, generationLimitMessage: slot.notice });
});

app.post("/api/generate-ai-cards", async (req, res) => {
  let generationLimitMessage;
  try {
    const { initData, occasion = "birthday", visualStyle = "premium", recipientName = "", details = "", variantCount = 2, quality = "low" } = req.body || {};
    const auth = validateOrUseBrowserMode(initData);
    const count = Math.min(3, Math.max(2, Number(variantCount || 2)));
    const slot = useGenerationSlot(res, auth.userId);
    if (!slot.allowed) return;
    generationLimitMessage = slot.notice;
    const images = await Promise.all(
      Array.from({ length: count }, (_, i) =>
        generateOneImageWithYandex({
          occasion,
          visualStyle,
          recipientName: String(recipientName || "").slice(0, 40),
          details: String(details || "").slice(0, 180),
          variantIndex: i,
          quality: normalizeImageQuality(quality)
        })
      )
    );
    res.json({ ok: true, images, generationLimitMessage });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "Внутренняя ошибка сервера.";
    const authError = /initData|подпись|auth_date|устарели|пользовател/i.test(message);
    res.status(authError ? 401 : 500).json({ error: message, generationLimitMessage });
  }
});

app.post("/api/send-card", async (req, res) => {
  try {
    const { initData, imageData, kind } = req.body || {};
    const newYearPhoto = kind === "new-year-photo";
    const auth = validateMaxInitData(initData);
    const rateKey = `send:${auth.userId}`;
    if (!rateAllowed(rateKey, 10, 10 * 60 * 1000)) {
      return res.status(429).json({ error: "Слишком много отправок. Попробуйте через несколько минут." });
    }
    const postcard = readPostcardAttachment(imageData, newYearPhoto);
    const botChatUrl = await getBotChatLink();
    if (!botChatUrl) return res.status(503).json({ error: "Не удалось получить ссылку на чат с ботом. Попробуйте ещё раз." });
    const token = await uploadPostcardToMax(postcard);
    const mid = await sendPostcardToUser({ userId: auth.userId, token, botChatUrl, newYearPhoto });
    if (mid === null) {
      return res.status(409).json({
        code: "max_chat_required",
        error: "MAX не нашёл диалог с ботом. Откройте чат и нажмите «Начать».",
        botChatUrl
      });
    }
    res.json({ ok: true, mid });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "Внутренняя ошибка сервера.";
    const authError = /initData|подпись|auth_date|устарели|пользовател/i.test(message);
    res.status(authError ? 401 : 500).json({ error: message });
  }
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(403).json({ error: "Запрос с этого сайта не разрешён." });
});

app.listen(PORT, () => {
  console.log(`Pozdrav MAX API v4.14.21 запущен на порту ${PORT}`);
  if (FRONTEND_ORIGIN === "https://mmstudio-oss.github.io") void startBotWelcome();
});
